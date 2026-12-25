/** Stage 100.2: locked config groups, production DEFAULT_AI_FLAGS alignment, seed guard and holdout contract. */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const tune = require('../../tune-huolong-weights');
const { DEFAULT_AI_FLAGS } = require('../../../games/huolong/ai/card-utils');

const PROD_TO_EVAL = Object.freeze({
  tactics: 'enableTactics',
  tacticsBottom: 'tacticsBottom',
  tacticsBottomOptimizer: 'tacticsBottomOptimizer',
  tacticsBottomSafeGuard: 'tacticsBottomSafeGuard',
  tacticsMultiFollowFix: 'tacticsMultiFollowFix',
  tacticsBid: 'tacticsBid',
  tacticsLeadThrow: 'tacticsLeadThrow',
  tacticsSmartLead: 'tacticsSmartLead',
  tacticsSafeLead: 'tacticsSafeLead',
  tacticsFollowRuff: 'tacticsFollowRuff',
  tacticsThreshold: 'tacticsThreshold',
  tacticsEndgameHeur: 'tacticsEndgameHeur',
  bid: 'enableBid',
  bayesian: 'enableBayesian',
  equivTt: 'enableEquivTt',
  endgamePimc: 'enablePimc',
  midPimc: 'enableMidPimc',
  pointDefense: 'enablePointDefense'
});

function run(test) {
  test('Stage 100.2 locks exactly two groups with production-aligned flags', () => {
    assert.strictEqual(tune.WAVE1_CONFIG_GROUPS.length, 2);
    assert.strictEqual(Object.isFrozen(tune.WAVE1_CONFIG_GROUPS), true);
    assert.deepStrictEqual(
      tune.WAVE1_CONFIG_GROUPS.map(group => group.id),
      ['baseline_bonus12_bid48', 'bonus16_bid48']
    );
    assert.deepStrictEqual(
      tune.WAVE1_CONFIG_GROUPS.map(group => [group.role, group.params.FOLLOW_RUFF_PARTNER_VOID_BONUS, group.params.BID_CALL_POWER_MIN]),
      [['baseline', 12, 48], ['candidate', 16, 48]]
    );
    for (const group of tune.WAVE1_CONFIG_GROUPS) {
      assert.strictEqual(Object.isFrozen(group), true, `${group.id} must be frozen`);
      assert.strictEqual(Object.isFrozen(group.params), true, `${group.id} params must be frozen`);
      assert.strictEqual(Object.isFrozen(group.flags), true, `${group.id} flags must be frozen`);
      assert.deepStrictEqual(Object.keys(group.params).sort(), ['BID_CALL_POWER_MIN', 'FOLLOW_RUFF_PARTNER_VOID_BONUS']);
      assert.deepStrictEqual(group.flags, {
        enableTactics: true,
        tacticsBottom: true,
        tacticsBottomOptimizer: DEFAULT_AI_FLAGS.tacticsBottomOptimizer,
        tacticsBottomSafeGuard: DEFAULT_AI_FLAGS.tacticsBottomSafeGuard,
        tacticsMultiFollowFix: DEFAULT_AI_FLAGS.tacticsMultiFollowFix,
        tacticsBid: true,
        tacticsLeadThrow: false,
        tacticsSmartLead: false,
        tacticsSafeLead: DEFAULT_AI_FLAGS.tacticsSafeLead,
        tacticsFollowRuff: true,
        tacticsThreshold: false,
        tacticsEndgameHeur: false,
        enableBid: true,
        enablePimc: false,
        enableBayesian: true,
        enableEquivTt: true,
        enableMidPimc: false,
        enablePointDefense: DEFAULT_AI_FLAGS.pointDefense,
        legacyLeadBonus: true
      });
    }
  });

  test('Evaluation baseline flags align item by item with production DEFAULT_AI_FLAGS', () => {
    const flags = tune.WAVE1_FLAGS;
    for (const [prodKey, evalKey] of Object.entries(PROD_TO_EVAL)) {
      assert.strictEqual(flags[evalKey], DEFAULT_AI_FLAGS[prodKey], `${evalKey} must equal DEFAULT_AI_FLAGS.${prodKey}`);
    }
    assert.strictEqual(flags.legacyLeadBonus, true, 'production resolveStage90Flags default legacyLeadBonus=true');
    assert.deepStrictEqual(
      Object.keys(flags).sort(),
      [...Object.values(PROD_TO_EVAL), 'legacyLeadBonus'].sort()
    );
    const evalFlags = tune.buildEvalFlags();
    for (const [prodKey, evalKey] of Object.entries(PROD_TO_EVAL)) {
      assert.strictEqual(evalFlags[evalKey], DEFAULT_AI_FLAGS[prodKey], `buildEvalFlags().${evalKey} must equal DEFAULT_AI_FLAGS.${prodKey}`);
    }
    assert.strictEqual(evalFlags.legacyLeadBonus, true, 'buildEvalFlags().legacyLeadBonus must mirror production default');
  });

  test('Stage 98 source defaults back baselineVerified=true for bonus12/bid48', () => {
    const tacticsSource = fs.readFileSync(path.join(__dirname, '../../../games/huolong/ai-tactics.js'), 'utf8');
    assert.match(tacticsSource, /sc\.callPower\s*>=\s*48\s*&&\s*sc\.T\s*>=\s*6/);
    assert.match(tacticsSource, /if \(bottomSafety >= 0\.65\)/);
    const leadSource = fs.readFileSync(path.join(__dirname, '../../../games/huolong/ai/lead-strategy.js'), 'utf8');
    assert.match(leadSource, /readEnvNumber\('HUOLONG_FOLLOW_RUFF_PARTNER_VOID_BONUS',\s*12\)/);
    assert.match(leadSource, /readEnvNumber\('HUOLONG_SMART_LEAD_ENEMY_VOID_PENALTY',\s*16\)/);
    assert.strictEqual(tune.STAGE98_ACTUAL_BID_CALL_POWER_MIN, 48);
    const baseline = tune.WAVE1_CONFIG_GROUPS[0];
    assert.strictEqual(baseline.baselineVerified, true);
    assert.strictEqual(baseline.stage98ActualBidCallPowerMin, 48);
    assert.strictEqual(baseline.params.BID_CALL_POWER_MIN, 48);
    assert.strictEqual(baseline.params.FOLLOW_RUFF_PARTNER_VOID_BONUS, 12);
  });

  test('Reserved holdout seeds stay blocked from train search and only the locked holdout path accepts them', () => {
    assert.deepStrictEqual(tune.WAVE1_HOLDOUT_SEEDS, [20261228, 20261229]);
    assert.deepStrictEqual(tune.parseArgs([]).trainSeeds, [20261224, 20261225]);
    assert.strictEqual(tune.parseArgs([]).evaluateHoldout, false);
    assert.strictEqual(tune.parseArgs(['--evaluate-holdout']).evaluateHoldout, true);
    assert.throws(() => tune.parseArgs(['--train-seeds', '20261228']), /reserved for the locked holdout evaluation/);
    assert.throws(() => tune.assertWave1TrainSeeds([20261224, 20261229]), /reserved for the locked holdout evaluation/);
    assert.throws(
      () => tune.validateWave1HoldoutOptions({ ...tune.parseArgs(['--evaluate-holdout']), configGroup: 'bonus16_bid48' }),
      /不接受 --config-group/
    );
    assert.throws(
      () => tune.validateWave1HoldoutOptions({ ...tune.parseArgs(['--evaluate-holdout', '--train-seeds', '20261224']), trainSeedsProvided: true }),
      /不接受 --train-seeds/
    );
  });

  test('Old holdout path returns recordOnly stats without promotion verdict fields', () => {
    const base = { summary: { d: 1.0 }, perSeed: [
      { seed: 20261228, d: 1.0, p99Ms: 3.0 },
      { seed: 20261229, d: 1.0, p99Ms: 3.0 }
    ] };
    const candidate = { summary: { d: 1.25 }, perSeed: [
      { seed: 20261228, d: 1.30, p99Ms: 4.0 },
      { seed: 20261229, d: 1.20, p99Ms: 4.0 }
    ] };
    const stats = tune.computeWave1HoldoutVerdict(base, candidate);
    assert.strictEqual(stats.recordOnly, true);
    assert.strictEqual(stats.overallDelta, 0.25);
    assert.deepStrictEqual(stats.perSeed.map(s => s.delta), [0.3, 0.2]);
    assert.strictEqual(stats.maxCandidateP99Ms, 4.0);
    for (const forbidden of ['passed', 'promoted', 'holdoutPass', 'passDelta', 'passPerSeed', 'passP99']) {
      assert.strictEqual(Object.prototype.hasOwnProperty.call(stats, forbidden), false, `recordOnly must not emit ${forbidden}`);
    }
    assert.throws(() => tune.computeWave1HoldoutVerdict(base, {
      summary: { d: 1.3 },
      perSeed: [{ seed: 20261228, d: 1.3, p99Ms: 4.0 }, { seed: 20261229, d: 1.3, p99Ms: NaN }]
    }), /非有限 P99/);
  });
}

module.exports = { run };
