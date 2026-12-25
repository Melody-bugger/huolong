/**
 * 攉龙 Stage 90-92 确定性 AI 单元测试（拆分自 test-huolong-rules.js）
 */
'use strict';
const assert = require('assert');
const rules = require('../../../games/huolong/rules');
const aiPimc = require('../../../games/huolong/ai-pimc');
const stage90Card = (deck, suit, value, idx = 0) => deck.filter(c => c.suit === suit && c.value === value)[idx];
function run(test) {
test('test_s92_value_net_leaf_sign_and_scale', () => {
  const deck = rules.createDeck();
  const hand = [stage90Card(deck, 'spade', 'K', 0), stage90Card(deck, 'heart', '7', 0)];
  const constModel = {
    version: 2,
    inputDim: 24,
    featureDim: 24,
    layers: [{ rows: 1, cols: 24, w: new Array(24).fill(0), b: [0.5] }]
  };
  const sim = {
    idleCampNet: 10,
    myCampNet: -10,
    nextLeader: 1,
    handsRemaining: { 0: [], 1: hand, 2: [], 3: [] }
  };
  const idleCtx = {
    rootIsBankerTeam: false,
    bankerTeam: new Set([0, 2]),
    bankerSeat: 0,
    trumpSuit: 'spade',
    trumpRank: '5',
    baseIdleScore: 0,
    valueModel: constModel,
    belief: null,
    leafBase: {}
  };
  const leafIdle = aiPimc.evaluateMidLeaf(sim, 1, idleCtx);
  assert.ok(Math.abs(leafIdle - (10 + 0.5 * 30)) < 1e-9, `闲家根 leafDeltaIdle=10+0.5*30=25，实际 ${leafIdle}`);
  const bankerCtx = { ...idleCtx, rootIsBankerTeam: true };
  const leafBanker = aiPimc.evaluateMidLeaf(sim, 0, bankerCtx);
  assert.ok(Math.abs(leafBanker - (10 - 0.5 * 30)) < 1e-9, `庄家根 vIdle 取反一次：10-15=-5，实际 ${leafBanker}`);
  assert.ok(leafIdle > 0 && leafBanker < 0, '同一局面闲家视角与庄家根换算符号相反、量纲锚定 vIdle*30');
  // 闲家不读真实底牌：用只读 feature20/21（knownBottomPoints / bottomSafety）的模型断言输出不受 leafBase.bottom* 影响
  const w = new Array(24).fill(0);
  w[20] = 1;
  w[21] = 1;
  const bottomModel = { version: 2, inputDim: 24, featureDim: 24, layers: [{ rows: 1, cols: 24, w, b: [0] }] };
  const ctxLeakA = {
    ...idleCtx,
    valueModel: bottomModel,
    leafBase: { bottomBigJokers: 3, knownBottomPoints: 40, publicBottomKnown: true }
  };
  const ctxLeakB = {
    ...idleCtx,
    valueModel: bottomModel,
    leafBase: { bottomBigJokers: 0, knownBottomPoints: 0, publicBottomKnown: false }
  };
  const leakA = aiPimc.evaluateMidLeaf(sim, 1, ctxLeakA);
  const leakB = aiPimc.evaluateMidLeaf(sim, 1, ctxLeakB);
  assert.strictEqual(leakA, leakB, '闲家叶子估值不得读取真实 bottomCards/底牌信息');
  assert.ok(Math.abs(leakA - 10) < 1e-9, '闲家 feature20/21 被屏蔽为 0');
});

test('test_s92_layered_budget_and_degrade_valve', () => {
  const v5 = aiPimc.computePimcValve(0, undefined, 5);
  assert.deepStrictEqual([v5.K, v5.W, v5.T_max, v5.N_max, v5.TOP_BRANCH], [5, 10, 35, 2000, 3], 'hand<=5 预算');
  const v6 = aiPimc.computePimcValve(0, undefined, 6);
  assert.deepStrictEqual([v6.K, v6.W, v6.T_max, v6.N_max, v6.TOP_BRANCH, v6.DEEP_BRANCH], [4, 8, 35, 1400, 3, 2], 'hand=6 预算');
  const v7 = aiPimc.computePimcValve(0, undefined, 7);
  assert.deepStrictEqual([v7.K, v7.W, v7.T_max, v7.N_max, v7.TOP_BRANCH], [4, 6, 35, 1000, 2], 'hand=7 预算');
  const v8h = aiPimc.computePimcValve(0, undefined, 8);
  assert.deepStrictEqual([v8h.K, v8h.W, v8h.T_max, v8h.N_max, v8h.TOP_BRANCH], [4, 6, 35, 1000, 2], 'hand=8 预算');
  const v12 = aiPimc.computePimcValve(0, undefined, 12);
  assert.deepStrictEqual([v12.K, v12.W, v12.T_max, v12.N_max, v12.TOP_BRANCH], [3, 4, 25, 500, 2], '9<=hand<=14 预算');
  assert.strictEqual(aiPimc.computePimcValve(0, undefined, 15), null, 'hand>14 无 PIMC 预算');
  // 降级阀 30<=lag<80
  const d5 = aiPimc.computePimcValve(40, undefined, 5);
  assert.deepStrictEqual([d5.W, d5.T_max, d5.level], [5, 15, 1], 'lag=40 hand5 降级');
  const d12 = aiPimc.computePimcValve(40, undefined, 12);
  assert.deepStrictEqual([d12.W, d12.T_max, d12.level], [3, 15, 1], 'lag=40 hand12 降级 W=max(3,floor(4/2))');
  assert.strictEqual(aiPimc.computePimcValve(80, undefined, 5), null, 'lag>=80 返回 null');
  // maxThinkMs 收紧
  const b8 = aiPimc.computePimcValve(0, 8, 5);
  assert.ok(b8.T_max === 8 && b8.W <= 2, `maxThinkMs=8 收紧 T=8,W<=2，实际 ${b8.T_max}/${b8.W}`);
  const b18 = aiPimc.computePimcValve(0, 18, 6);
  assert.ok(b18.T_max === 18 && b18.W <= 4, `maxThinkMs=18 收紧 T=18,W<=4，实际 ${b18.T_max}/${b18.W}`);
  const b30 = aiPimc.computePimcValve(0, 30, 7);
  assert.ok(b30.T_max === 30 && b30.W <= 6, `maxThinkMs=30 收紧 T=30,W<=6，实际 ${b30.T_max}/${b30.W}`);
  assert.strictEqual(aiPimc.computePimcValve(0, 0, 5), null, 'maxThinkMs<=0 返回 null');
});

}

module.exports = { run };
