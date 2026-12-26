'use strict';

const assert = require('assert');
const { createDeck } = require('../../../games/huolong/rules');
const { runFastKernelRollout, FAST_ROLLOUT_CONFIG } = require('../../../games/huolong/ai/fast-rollout');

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

  // 将剩余牌中 146 张放进 playedHistory（使未见池精确等于 2*2 + 2*2 + 2*2 + 6? -> 改为严格 4 张剩余：对家/两家已出完本墩，手牌剩 2 张，底牌 6 张）
  const remaining = [];
  for (const arr of pool.values()) {
    for (const c of arr) remaining.push(c);
  }
  // total deck = 162; lead(2)+f1(2)+f2(2)+myHand(4)=10; remaining=152
  // 我们需要 otherNeedSum: seat 0=2, seat 2=2, seat 3=2 => 6, plus bottom=6 => unseen=12
  // 因此 playedCards 放 152 - 12 = 140 张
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

function run(test) {
  test('fast-rollout tactical ruff preference', testTacticalRuffPreference);
  test('fast-rollout non-conserved returns null', testNonConservedReturnsNull);
  test('fast-rollout determinism across 3 runs', testDeterminismThreeRuns);
}

if (require.main === module) {
  run((_name, fn) => fn());
  console.log('ai-fast-rollout-core: 3/3 passed');
}

module.exports = { run };
