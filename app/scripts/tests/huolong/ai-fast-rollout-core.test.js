'use strict';

const assert = require('assert');
const { createDeck } = require('../../../games/huolong/rules');
const fk = require('../../../games/huolong/ai/fast-kernel');
const { runFastKernelRollout, computeShrunkScore, pickFastRolloutMove, FAST_ROLLOUT_CONFIG } = require('../../../games/huolong/ai/fast-rollout');

function cardKey(c) {
  if (c.jokerType === 'big' || c.value === 'BJ') return 'BJ';
  if (c.jokerType === 'small' || c.value === 'SJ') return 'SJ';
  return `${c.suit}:${c.value}`;
}

function buildPool(deck) {
  const map = new Map();
  for (const c of deck) {
    const k = cardKey(c);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(c);
  }
  return map;
}

function take(pool, key, count = 1) {
  const arr = pool.get(key);
  assert.ok(arr && arr.length >= count, `missing ${key} x${count}`);
  return arr.splice(0, count);
}

function buildTacticalState() {
  const pool = buildPool(createDeck());
  // 庄家 top(0) 领出黑桃 K 对（20 分）；我方 left(1) 绝黑桃，末家前已有两家跟无分黑桃
  const leadPair = take(pool, 'spade:K', 2);
  const f1 = take(pool, 'spade:3', 2);
  const f2 = take(pool, 'spade:4', 2);

  // 我方手牌：主牌对子（红桃 7 对，必毙 20 分副对）vs 梅花 10 对（乱垫送 10 分以上）
  const ruffPair = take(pool, 'heart:7', 2);
  const dumpPair = take(pool, 'club:10', 2);
  const myHand = [...ruffPair, ...dumpPair];

  // 将剩余牌中 140 张放进 playedCards，精确匹配 3*2+6=12 未见牌
  const remaining = [];
  for (const arr of pool.values()) {
    for (const c of arr) remaining.push(c);
  }
  const playedCards = remaining.slice(0, 140);

  const player = { position: 'right', hand: myHand };
  const gs = {
    trumpSuit: 'heart',
    currentLevel: '5',
    bankerPosition: 'top',
    playedCards,
    roundPlays: [
      { position: 'top', cards: leadPair },
      { position: 'left', cards: f1 },
      { position: 'bottom', cards: f2 }
    ]
  };
  const candRuff = { cand: { cards: ruffPair } };
  const candDump = { cand: { cards: dumpPair } };
  const belief = {
    voidSuits: [
      [],
      [],
      [],
      ['spade']
    ]
  };
  return { topEvaluated: [candRuff, candDump], candRuff, candDump, player, gs, belief };
}

function testTacticalRuffPreference() {
  const { topEvaluated, candRuff, candDump, player, gs, belief } = buildTacticalState();
  const res = runFastKernelRollout(topEvaluated, player, gs, belief);
  assert.ok(res && res.worldsUsed === FAST_ROLLOUT_CONFIG.worlds, 'expected full worldsUsed');
  const sRuff = res.scores.get(candRuff);
  const sDump = res.scores.get(candDump);
  assert.ok(sRuff && sDump, 'expected score entry for each candidate');
  const avgRuff = sRuff.totalValue / sRuff.count;
  const avgDump = sDump.totalValue / sDump.count;
  assert.ok(avgRuff > avgDump, `expected ruff (${avgRuff}) > dump (${avgDump})`);
}

function testNonConservedReturnsNull() {
  const { topEvaluated, player, gs, belief } = buildTacticalState();
  // 故意删除 2 张已出牌导致未见牌总数 != 他家需求 + 底牌
  const brokenGs = {
    ...gs,
    playedCards: gs.playedCards.slice(0, gs.playedCards.length - 2)
  };
  const res = runFastKernelRollout(topEvaluated, player, brokenGs, belief);
  assert.strictEqual(res, null, 'non-conserved card pool must return null safely');
}

function testDeterminismThreeRuns() {
  const { topEvaluated, candRuff, candDump, player, gs, belief } = buildTacticalState();
  const r1 = runFastKernelRollout(topEvaluated, player, gs, belief);
  const r2 = runFastKernelRollout(topEvaluated, player, gs, belief);
  const r3 = runFastKernelRollout(topEvaluated, player, gs, belief);
  assert.ok(r1 && r2 && r3, 'expected deterministic non-null results');
  for (const r of [r2, r3]) {
    assert.strictEqual(r.worldsUsed, r1.worldsUsed);
    assert.strictEqual(r.scores.get(candRuff).totalValue, r1.scores.get(candRuff).totalValue);
    assert.strictEqual(r.scores.get(candDump).totalValue, r1.scores.get(candDump).totalValue);
    assert.strictEqual(r.scores.get(candRuff).trick1Wins, r1.scores.get(candRuff).trick1Wins);
    assert.strictEqual(r.scores.get(candDump).trick1Wins, r1.scores.get(candDump).trick1Wins);
  }
}

function testVarianceShrinkAndLastTrickGuard() {
  // 同等均分优势 +10：稳定赢 > 高噪声震荡；末墩 0 桌分必反超保/抠底
  const W = 12, stable = computeShrunkScore(0, 10 * W, 100 * W, W, FAST_ROLLOUT_CONFIG);
  let noisySq = 0;
  for (let i = 0; i < W; i++) { const v = i % 2 === 0 ? 50 : -30; noisySq += v * v; }
  const noisy = computeShrunkScore(0, 10 * W, noisySq, W, FAST_ROLLOUT_CONFIG);
  assert.ok(stable > noisy, `expected stable (${stable}) > noisy (${noisy})`);
  const meta = fk.createKernelMeta('heart', '5'), hand = new Uint8Array(54);
  hand[1 * 13 + 4] = 1; hand[3 * 13 + 1] = 1; // trump heart 6 vs off-suit club 3
  const pick = pickFastRolloutMove(hand, new Int32Array([fk.encodeMove1(1), 0, 0, 0]), 1, 1, 0, 1, meta, new Int32Array(32));
  assert.strictEqual(pick, fk.encodeMove1(1 * 13 + 4), 'must win last trick with 0 pts');
}

function run(test) {
  test('fast-rollout tactical ruff preference', testTacticalRuffPreference);
  test('fast-rollout non-conserved returns null', testNonConservedReturnsNull);
  test('fast-rollout determinism across 3 runs', testDeterminismThreeRuns);
  test('fast-rollout variance shrink and last-trick bottom guard', testVarianceShrinkAndLastTrickGuard);
}

if (require.main === module) {
  run((_name, fn) => fn());
  console.log('ai-fast-rollout-core: 4/4 passed');
}

module.exports = { run };
