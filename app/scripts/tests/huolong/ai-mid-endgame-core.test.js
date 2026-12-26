'use strict';

const assert = require('assert');
const { createDeck } = require('../../../games/huolong/rules');
const { MID_ENDGAME_CONFIG, solveMidEndgame, selectMidDominantCandidate } = require('../../../games/huolong/ai/mid-endgame-search');

function cardKey(c) {
  if (c.jokerType === 'big' || c.value === 'BJ') return 'BJ';
  if (c.jokerType === 'small' || c.value === 'SJ') return 'SJ';
  return `${c.suit}:${c.value}`;
}

function buildPool() {
  const map = new Map();
  for (const c of createDeck()) {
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

function buildRuffRiskState() {
  const pool = buildPool();
  // 庄家 top(0) 跟牌 4 张：桌面黑桃 K(10)+黑桃 10(10)=20 分，对手赢墩；错误基线垫 0 分梅花 3，正确应对用红桃 6 主毙赢下 20 分与底牌控制
  const heart6 = take(pool, 'heart:6', 1);
  const club3 = take(pool, 'club:3', 1);
  const club4 = take(pool, 'club:4', 1);
  const diamond3 = take(pool, 'diamond:3', 1);
  const myHand = [...heart6, ...club3, ...club4, ...diamond3];

  const bottom = [
    ...take(pool, 'club:K', 1),
    ...take(pool, 'club:10', 2),
    ...take(pool, 'club:5', 1),
    ...take(pool, 'diamond:4', 2)
  ];
  const lead1 = take(pool, 'spade:K', 1);
  const f2 = take(pool, 'spade:10', 1);
  const f3 = take(pool, 'spade:3', 1);

  // 未见 9 张（3 家各 3 张，全为小副牌，无主）
  const unseen = [
    ...take(pool, 'diamond:6', 3),
    ...take(pool, 'diamond:7', 3),
    ...take(pool, 'diamond:8', 3)
  ];
  const unseenSet = new Set(unseen.map(c => c.id));
  const usedIds = new Set([...myHand, ...bottom, ...lead1, ...f2, ...f3].map(c => c.id));
  const playedCards = [];
  for (const arr of pool.values()) {
    for (const c of arr) {
      if (!usedIds.has(c.id) && !unseenSet.has(c.id)) playedCards.push(c);
    }
  }

  const gs = {
    trumpSuit: 'heart',
    currentLevel: '5',
    bankerPosition: 'top',
    bottom,
    playedCards,
    roundPlays: [
      { position: 'left', cards: lead1 },
      { position: 'bottom', cards: f2 },
      { position: 'right', cards: f3 }
    ]
  };
  // 庄家 top(0) 跟牌 4 张：桌面黑桃 K(10)+黑桃 10(10)=20 分；错误基线急于用唯一主牌红桃 6 毙 20 分（导致末墩丢 35 分底牌=-35），正确策略保留红桃 6 护底（-20）
  const belief = { voidSuits: [['spade'], [], [], []] };
  const ranked = [heart6, club3, club4, diamond3];
  return { gs, myHand, baseline: heart6, belief, ranked, flags: { tactics: true, midEndgameSearch: true } };
}

function testWindowAndFallback() {
  const { gs, myHand, baseline, belief, ranked, flags } = buildRuffRiskState();
  // hand.length === 3（属 fastEndgameSolver）与 === 8（超出窗口）均返回 null
  assert.strictEqual(solveMidEndgame(gs, 0, myHand.slice(0, 3), baseline, belief, flags, ranked), null);
  const hand8 = [...myHand, ...myHand.slice(0, 3)];
  assert.strictEqual(solveMidEndgame(gs, 0, hand8, baseline, belief, flags, ranked), null);
  // 开关关闭返回 null
  assert.strictEqual(solveMidEndgame(gs, 0, myHand, baseline, belief, { tactics: true, midEndgameSearch: false }, ranked), null);
  // 残缺牌库（不守恒）返回 null
  const brokenGs = { ...gs, playedCards: gs.playedCards.slice(0, gs.playedCards.length - 2) };
  assert.strictEqual(solveMidEndgame(brokenGs, 0, myHand, baseline, belief, flags, ranked), null);
}

function testAdversarialRuffDetection() {
  const { gs, myHand, baseline, belief, ranked, flags } = buildRuffRiskState();
  const res = solveMidEndgame(gs, 0, myHand, baseline, belief, flags, ranked);
  assert.ok(Array.isArray(res) && res.length === 1, 'expected valid override move');
  assert.notStrictEqual(res[0].id, baseline[0].id, 'must avoid ruffed spade A baseline');
}

function testCrnPairedGating() {
  const W = MID_ENDGAME_CONFIG.worlds;
  // 高噪声假优势：wins=1, losses=11（1 次 +80，11 次 -5 => avg=+2.08 > 1.5 但多数输且高 SE）
  const dNoise = [80, -5, -5, -5, -5, -5, -5, -5, -5, -5, -5, -5];
  let sumN = 0, sqN = 0, wN = 0, lN = 0;
  for (const d of dNoise) { sumN += d; sqN += d * d; if (d > 0) wN++; else if (d < 0) lN++; }
  assert.strictEqual(selectMidDominantCandidate(2, W, [0, sumN], [0, sqN], [0, wN], [0, lN], MID_ENDGAME_CONFIG), -1);

  // 稳定多数优势：wins=10, losses=0（10 次 +5，2 次 0 => avg=+4.17, 高 t 值）
  const dGood = [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 0, 0];
  let sumG = 0, sqG = 0, wG = 0, lG = 0;
  for (const d of dGood) { sumG += d; sqG += d * d; if (d > 0) wG++; else if (d < 0) lG++; }
  assert.strictEqual(selectMidDominantCandidate(2, W, [0, sumG], [0, sqG], [0, wG], [0, lG], MID_ENDGAME_CONFIG), 1);
}

function testDeterminismAndImmutability() {
  const { gs, myHand, baseline, belief, ranked, flags } = buildRuffRiskState();
  const snap = JSON.stringify(myHand);
  const r1 = solveMidEndgame(gs, 0, myHand, baseline, belief, flags, ranked);
  const r2 = solveMidEndgame(gs, 0, myHand, baseline, belief, flags, ranked);
  const r3 = solveMidEndgame(gs, 0, myHand, baseline, belief, flags, ranked);
  assert.deepStrictEqual(r2, r1);
  assert.deepStrictEqual(r3, r1);
  assert.strictEqual(JSON.stringify(myHand), snap, 'input hand must not be mutated');
}

function run(test) {
  test('mid-endgame window exclusion and fallback', testWindowAndFallback);
  test('mid-endgame adversarial ruff detection', testAdversarialRuffDetection);
  test('mid-endgame CRN paired gating', testCrnPairedGating);
  test('mid-endgame determinism and immutability', testDeterminismAndImmutability);
}

if (require.main === module) {
  run((_name, fn) => fn());
  console.log('ai-mid-endgame-core: 4/4 passed');
}

module.exports = { run };
