/**
 * 攉龙 Stage 90-92 确定性 AI 单元测试（拆分自 test-huolong-rules.js）
 */
'use strict';
const assert = require('assert');
const rules = require('../../../games/huolong/rules');
const aiBelief = require('../../../games/huolong/ai-belief');
const aiPimc = require('../../../games/huolong/ai-pimc');
const makeStage90Rng = (seed) => () => {
  seed |= 0;
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const stage90Card = (deck, suit, value, idx = 0) => deck.filter(c => c.suit === suit && c.value === value)[idx];
function run(test) {
test('test_pimc_endgame_multi_trick_and_fallback', () => {
  const deck = rules.createDeck();
  const bj = stage90Card(deck, 'joker', 'BJ', 0);
  const myHand = [bj, stage90Card(deck, 'club', '4', 0), stage90Card(deck, 'diamond', '4', 0)];
  const bottomCards = [
    stage90Card(deck, 'heart', 'K', 0),
    stage90Card(deck, 'diamond', 'K', 0),
    stage90Card(deck, 'club', '10', 0),
    stage90Card(deck, 'club', '8', 0),
    stage90Card(deck, 'diamond', '7', 0),
    stage90Card(deck, 'club', '6', 0)
  ];
  assert.strictEqual(bottomCards.reduce((s, c) => s + rules.getCardScore(c.value), 0), 30);
  const leadCard = stage90Card(deck, 'heart', 'Q', 0);
  const dist = {
    0: [stage90Card(deck, 'heart', 'A', 0), stage90Card(deck, 'heart', 'J', 0), stage90Card(deck, 'heart', '6', 0)],
    1: [stage90Card(deck, 'heart', '9', 0), stage90Card(deck, 'heart', '8', 0)],
    3: [stage90Card(deck, 'spade', '4', 0), stage90Card(deck, 'spade', '6', 0), stage90Card(deck, 'heart', '7', 0)]
  };
  const allDist = [...dist[0], ...dist[1], ...dist[3]];
  const usedIds = new Set([...myHand, ...bottomCards, leadCard, ...allDist].map(c => c.id));
  const played = deck.filter(c => !usedIds.has(c.id));
  const playedHistory = played.map(c => ({ seat: 0, position: 'top', cards: [c] }));
  const handCounts = [3, 2, 3, 3];
  const belief = aiBelief.buildBeliefState({
    mySeat: 2, myHand, playedHistory, currentTrick: [{ seat: 1, position: 'left', cards: [leadCard] }],
    bankerSeat: 2, bottomCards, trumpSuit: 'spade', trumpRank: '5', callHistory: null, handCounts
  });
  assert.strictEqual(belief.remainingTotal, 8, '残局未知池守恒为 8 张');
  for (const seat of [0, 1, 3]) {
    belief.knownCards[seat] = dist[seat].map(c => ({ seat, card: c, key: `${c.suit}|${c.value}` }));
  }
  const legalPlays = [
    { cards: [myHand[1]], utility: 5 },
    { cards: [myHand[2]], utility: 4 },
    { cards: [myHand[0]], utility: -20 }
  ];
  const baseParams = {
    mySeat: 2, bankerSeat: 2, hand: myHand, legalPlays, belief, handCounts, bottomCount: 6,
    currentTrick: [{ seat: 1, cards: [leadCard] }], trumpSuit: 'spade', trumpRank: '5',
    baseIdleScore: 100, eventLoopLagMs: 0, enablePimc: true, lastTrickMult: 1
  };
  const res1 = aiPimc.solvePimc({ ...baseParams, rng: makeStage90Rng(20261224) });
  assert.ok(res1 && res1.worldsUsed >= 2, 'PIMC 应返回有效结果');
  assert.notStrictEqual(res1.chosenCards[0].id, bj.id, '庄家残局 3 手应先放走 0 分小墩，不可提前交出唯一顶张大主');
  const res2 = aiPimc.solvePimc({ ...baseParams, rng: makeStage90Rng(20261224) });
  assert.strictEqual(res1.chosenCards[0].id, res2.chosenCards[0].id, '固定种子下应确定性复现');
  assert.ok(res1.worldsUsed >= 2, `PIMC 应至少完成 2 个世界，实际 ${res1.worldsUsed}`);
  const v8 = aiPimc.computePimcValve(0, 8);
  assert.strictEqual(v8.T_max, 8, 'maxThinkMs=8 时 T_max 收紧到 8ms');
  assert.ok(v8.W <= 2, `maxThinkMs=8 时 W<=2，实际 ${v8.W}`);
  const v18 = aiPimc.computePimcValve(0, 18);
  assert.strictEqual(v18.T_max, 18, 'maxThinkMs=18 时 T_max 收紧到 18ms');
  assert.ok(v18.W <= 4, `maxThinkMs=18 时 W<=4，实际 ${v18.W}`);
  assert.strictEqual(aiPimc.computePimcValve(0, 0), null, 'maxThinkMs<=0 直接降级 null');
  assert.strictEqual(aiPimc.computePimcValve(100, 18), null, 'lag>=80 仍直接降级 null');
  const tBudget = Date.now();
  const resBudget = aiPimc.solvePimc({ ...baseParams, maxThinkMs: 8, rng: makeStage90Rng(7) });
  const elapsedBudget = Date.now() - tBudget;
  assert.ok(resBudget === null || (resBudget.worldsUsed >= 2 && resBudget.valve.T_max <= 8 && resBudget.valve.W <= 2), '预算收紧后仍满足降级语义');
  assert.ok(elapsedBudget < 30, `8ms 预算调用应快速返回，实际 ${elapsedBudget}ms`);
  const t0 = Date.now();
  const resLag = aiPimc.solvePimc({ ...baseParams, eventLoopLagMs: 100, rng: makeStage90Rng(1) });
  const elapsedLag = Date.now() - t0;
  assert.strictEqual(resLag, null, 'eventLoopLagMs=100 立即返回 null');
  assert.ok(elapsedLag < 15, `高负载降级应立即返回 <15ms，实际 ${elapsedLag}ms`);
});

}

module.exports = { run };
