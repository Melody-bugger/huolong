'use strict';

const assert = require('assert');
const { createDeck } = require('../../../games/huolong/rules');
const fk = require('../../../games/huolong/ai/fast-kernel');
const {
  FAST_BOTTOM_CONFIG,
  searchBestBottom,
  buildBottomCandidates,
  selectBottomDominantCandidate
} = require('../../../games/huolong/ai/fast-bottom-search');

function cardKey(c) {
  if (c.jokerType === 'big' || c.value === 'BJ') return 'BJ';
  if (c.jokerType === 'small' || c.value === 'SJ') return 'SJ';
  return `${c.suit}:${c.value}`;
}

function buildHand45Fixture() {
  const map = new Map();
  for (const c of createDeck()) {
    const k = cardKey(c);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(c);
  }
  const take = (k, n = 1) => {
    const arr = map.get(k);
    assert.ok(arr && arr.length >= n, `missing ${k} x${n}`);
    return arr.splice(0, n);
  };
  // 45 张含 3 张同面值 club:7、3 张 diamond:K、短副门 spade（10/5/3）、副 A、主牌（heart/2/5/BJ/SJ）
  const hand = [
    ...take('club:7', 3),
    ...take('diamond:K', 3),
    ...take('spade:10', 1),
    ...take('spade:5', 1),
    ...take('spade:3', 1),
    ...take('spade:A', 1),
    ...take('club:A', 2),
    ...take('diamond:A', 1),
    ...take('club:K', 1),
    ...take('club:10', 1),
    ...take('diamond:10', 1),
    ...take('club:3', 1),
    ...take('club:4', 1),
    ...take('club:6', 1),
    ...take('club:8', 1),
    ...take('club:9', 1),
    ...take('diamond:3', 1),
    ...take('diamond:4', 1),
    ...take('diamond:6', 1),
    ...take('diamond:7', 1),
    ...take('diamond:8', 1),
    ...take('diamond:9', 1),
    ...take('diamond:J', 1),
    ...take('BJ', 2),
    ...take('SJ', 1),
    ...take('heart:5', 2),
    ...take('heart:2', 2),
    ...take('heart:A', 2),
    ...take('heart:K', 2),
    ...take('heart:Q', 2),
    ...take('heart:J', 2),
    ...take('heart:9', 2)
  ];
  assert.strictEqual(hand.length, 45, 'fixture must be exactly 45 cards');
  // 故意取包含 3 张 club:7 的 6 张作为 greedyBottom 锚点
  const greedy = [hand[0], hand[1], hand[2], hand[6], hand[7], hand[8]];
  return { hand45: hand, greedy };
}

function testDuplicateIndexSafety() {
  const { hand45, greedy } = buildHand45Fixture();
  const meta = fk.createKernelMeta('heart', '5');
  const baseMask = new Uint8Array(45);
  const greedyIds = new Set(greedy.map(c => c.id));
  for (let i = 0; i < 45; i++) if (greedyIds.has(hand45[i].id)) baseMask[i] = 1;
  const handIds = new Set(hand45.map(c => c.id));

  const gen = buildBottomCandidates(hand45, baseMask, meta, 6);
  assert.ok(gen && gen.masks.length >= 1);
  for (const m of gen.masks) {
    const picked = [];
    for (let i = 0; i < 45; i++) if (m[i]) picked.push(hand45[i]);
    assert.strictEqual(picked.length, 6, 'candidate must have strictly 6 cards');
    const uniq = new Set(picked.map(c => c.id));
    assert.strictEqual(uniq.size, 6, 'candidate physical card.id must be unique');
    for (const id of uniq) assert.ok(handIds.has(id), 'card.id must belong to hand45');
  }
  const chosen = searchBestBottom(hand45, greedy, 'heart', '5', { bottomCount: 6 });
  assert.strictEqual(chosen.length, 6);
  assert.strictEqual(new Set(chosen.map(c => c.id)).size, 6);
}

function testMultiPrototypeAndDedup() {
  const { hand45, greedy } = buildHand45Fixture();
  const meta = fk.createKernelMeta('heart', '5');
  const baseMask = new Uint8Array(45);
  const greedyIds = new Set(greedy.map(c => c.id));
  for (let i = 0; i < 45; i++) if (greedyIds.has(hand45[i].id)) baseMask[i] = 1;
  const gen = buildBottomCandidates(hand45, baseMask, meta, 6);
  assert.ok(gen && gen.masks.length >= 3, `expected >=3 unique prototypes, got ${gen && gen.masks.length}`);
  assert.deepStrictEqual(Array.from(gen.masks[0]), Array.from(baseMask), 'cand[0] must be greedyBottom');
  const sigs = new Set(gen.counts.map(c => Array.from(c).join(',')));
  assert.strictEqual(sigs.size, gen.counts.length, 'candidates must be deduplicated by 54-slot counts');
}

function testCrnPairedGating() {
  const W = FAST_BOTTOM_CONFIG.worlds;
  // 噪声假优势：wins=2, losses=14（2 次 +60，14 次 -5 => avg=+3.125 > 3.0 但多数输）
  const dNoise = [60, 60, -5, -5, -5, -5, -5, -5, -5, -5, -5, -5, -5, -5, -5, -5];
  let sN = 0, qN = 0, wN = 0, lN = 0;
  for (const d of dNoise) { sN += d; qN += d * d; if (d > 0) wN++; else if (d < 0) lN++; }
  assert.strictEqual(selectBottomDominantCandidate(2, W, [0, sN], [0, qN], [0, wN], [0, lN], FAST_BOTTOM_CONFIG), -1);

  // 稳定净胜：avgGain=+8, wins=13, losses=1
  const dWin = [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 0, 0, -2];
  let sW = 0, qW = 0, wW = 0, lW = 0;
  for (const d of dWin) { sW += d; qW += d * d; if (d > 0) wW++; else if (d < 0) lW++; }
  assert.strictEqual(selectBottomDominantCandidate(2, W, [0, sW], [0, qW], [0, wW], [0, lW], FAST_BOTTOM_CONFIG), 1);
}

function testDeterminismAndImmutability() {
  const { hand45, greedy } = buildHand45Fixture();
  const hSnap = JSON.stringify(hand45);
  const gSnap = JSON.stringify(greedy);
  const r1 = searchBestBottom(hand45, greedy, 'heart', '5', { bottomCount: 6 });
  const r2 = searchBestBottom(hand45, greedy, 'heart', '5', { bottomCount: 6 });
  const r3 = searchBestBottom(hand45, greedy, 'heart', '5', { bottomCount: 6 });
  assert.deepStrictEqual(r2, r1);
  assert.deepStrictEqual(r3, r1);
  assert.strictEqual(JSON.stringify(hand45), hSnap, 'hand45 must not be mutated');
  assert.strictEqual(JSON.stringify(greedy), gSnap, 'greedyBottom must not be mutated');
}

function run(test) {
  test('fast-bottom 3-deck duplicate index safety', testDuplicateIndexSafety);
  test('fast-bottom multi-prototype generation and dedup', testMultiPrototypeAndDedup);
  test('fast-bottom CRN paired gating', testCrnPairedGating);
  test('fast-bottom determinism and immutability', testDeterminismAndImmutability);
}

if (require.main === module) {
  run((_name, fn) => fn());
  console.log('ai-fast-bottom-core: 4/4 passed');
}

module.exports = { run };
