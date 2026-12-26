'use strict';
const assert = require('assert');
const fs = require('fs');
const rules = require('../../../games/huolong/rules');
const fk = require('../../../games/huolong/ai/fast-kernel');
const solver = require('../../../games/huolong/ai/fast-endgame-solver');
const { computeVipHint } = require('../../../games/huolong/hint-ai');
const { getHintCards } = require('../../../games/huolong/bot');
const { resolveStage90Flags, DEFAULT_AI_FLAGS } = require('../../../games/huolong/ai/card-utils');
const { buildAlignedDecisionGs, buildProductionEvalFlags, ALL_OFF_AI_FLAGS } = require('../../benchmark-sim');
const positions = ['top', 'left', 'bottom', 'right'];

// Real 162-card deals and legal prefixes; history deliberately includes current
// plays, matching turn-flow (benchmark keeps only completed tricks).
function fixture(seed, target, mySeat) {
  const rng = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const deck = rules.createDeck();
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const c = deck[i]; deck[i] = deck[j]; deck[j] = c;
  }
  const hands = Array.from({ length: 4 }, (_, i) => deck.slice(i * 39, i * 39 + 39));
  const bottom = deck.slice(156);
  const meta = fk.createKernelMeta('spade', '3');
  const history = [], trick = [], codes = [];
  let leader = 0, seat = 0, idleScore = 0;
  const buf = new Int32Array(20000);
  while (hands[seat].length) {
    if (seat === mySeat && hands[seat].length === target) return {
      player: { position: positions[seat], hand: hands[seat].slice() },
      gs: { trumpSuit: 'spade', currentLevel: '3', bankerPosition: 'top',
        idleScore, roundPlays: trick.slice(), playedHistory: history.slice(),
        handCounts: hands.map(h => h.length), visibleBottomCards: mySeat === 0 ? bottom : null }
    };
    const counts = fk.cardsToCounts(hands[seat]);
    const n = trick.length ? fk.generateLegalFollowMoves(counts, codes[0], meta, buf)
      : fk.generateLegalLeadMoves(counts, meta, buf);
    assert.ok(n > 0);
    const move = buf[Math.floor(rng() * n)];
    const cards = fk.moveCodeToCards(move, hands[seat]);
    assert.strictEqual((trick.length ? rules.validatePlay(hands[seat], cards.map(c => c.id), {
      trumpSuit: 'spade', currentLevel: '3', roundPlays: trick
    }) : rules.validateLead(cards)).ok, true);
    const ids = new Set(cards.map(c => c.id));
    hands[seat] = hands[seat].filter(c => !ids.has(c.id));
    const play = { position: positions[seat], seat, cards };
    trick.push(play); history.push(play); codes.push(move);
    if (trick.length === 4) {
      const wr = fk.resolveTrickWinner(...codes, leader, meta);
      leader = wr & 3;
      if (leader & 1) idleScore += wr >>> 2;
      trick.length = 0; codes.length = 0; seat = leader;
    } else seat = (seat + 1) & 3;
  }
  return null;
}

function baseline(position) {
  const { player, gs } = position;
  const counts = fk.cardsToCounts(player.hand), meta = fk.createKernelMeta(gs.trumpSuit, gs.currentLevel);
  const buf = new Int32Array(32);
  if (gs.roundPlays.length) fk.generateLegalFollowMoves(counts, fk.cardsToMoveCode(gs.roundPlays[0].cards), meta, buf);
  else fk.generateLegalLeadMoves(counts, meta, buf);
  return fk.moveCodeToCards(buf[0], player.hand).map(c => c.id);
}

function solve(position, ids = baseline(position)) {
  const diagnostics = {};
  const result = solver.solveFastEndgame(position.player, position.gs, ids, { enabled: true, diagnostics });
  assert.strictEqual(diagnostics.worlds, 12);
  assert.strictEqual(diagnostics.roots[0], fk.cardsToMoveCode(position.player.hand.filter(c => ids.includes(c.id))));
  assert.ok(diagnostics.nodes <= 12 * diagnostics.roots.length * Math.max(40, Math.floor(420 / diagnostics.roots.length)));
  for (const move of diagnostics.roots) {
    const cards = fk.moveCodeToCards(move, position.player.hand);
    assert.strictEqual((position.gs.roundPlays.length ? rules.validatePlay(position.player.hand, cards.map(c => c.id), position.gs) : rules.validateLead(cards)).ok, true);
  }
  if (result) {
    assert.strictEqual(rules.validatePlay(position.player.hand, result.cardIds, position.gs).ok, true);
    assert.ok(diagnostics.means[diagnostics.chosenIndex] - diagnostics.means[0] >= 0.15);
  }
  return { result, diagnostics };
}

function run(test) {
  test('Stage111 three cards: banker big-joker retention, legal sampled search (no forced-win claim)', () => {
    const p = fixture(111094, 3, 0);
    const big = p.player.hand.find(c => c.jokerType === 'big');
    const { result, diagnostics } = solve(p, [big.id]);
    assert.ok(result && !result.cardIds.includes(big.id), 'replacement retains the big joker');
    console.log(`  Stage111 joker seed=111094 retained=true cutoffs=${diagnostics.cutoffs}`);
  });
  test('Stage111 two cards: idle trump retention and bottom sampling legality', () => {
    const p = fixture(112007, 2, 1);
    const main = p.player.hand.find(c => rules.isMainCard(c, 'spade', '3'));
    const { result, diagnostics } = solve(p, [main.id]);
    assert.ok(result && !result.cardIds.includes(main.id), 'replacement retains trump');
    const publicState = solver.preparePublicState(p.player, p.gs);
    const world = solver.sampleWorld(publicState, () => 0.375);
    assert.strictEqual(world.bottom.reduce((a, b) => a + b), 6);
    const combined = new Uint8Array(world.bottom);
    for (let seat = 0; seat < 4; seat++) {
      assert.strictEqual(world.hands[seat].reduce((a, b) => a + b), publicState.sizes[seat]);
      for (let id = 0; id < 54; id++) combined[id] += world.hands[seat][id];
    }
    for (let id = 0; id < 54; id++) assert.ok(combined[id] <= 3);
    console.log(`  Stage111 trump seed=112007 retained=true cutoffs=${diagnostics.cutoffs}; no guaranteed-kouDi claim`);
  });
  test('Stage111 four cards: point avoidance with real legal prefixes and budget cutoffs', () => {
    const p = fixture(113001, 4, 1);
    assert.ok(p);
    const { result, diagnostics } = solve(p, ['0club5']);
    assert.ok(result && result.cardIds.every(id => rules.getCardScore(p.player.hand.find(c => c.id === id).value) === 0));
    assert.ok(diagnostics.roots.length >= 1);
    assert.ok(diagnostics.cutoffs >= 0);
    assert.ok(fs.statSync(require.resolve('../../../games/huolong/ai/fast-endgame-solver')).size <= 18 * 1024);
    assert.ok(fs.statSync(__filename).size <= 12 * 1024);
  });
  test('Stage111 privacy: opponent hand Proxy and nonbanker bottom getters never read', () => {
    const p = fixture(114001, 4, 1);
    const trap = new Proxy({}, { get() { throw new Error('hidden hand accessed'); }, ownKeys() { throw new Error('hidden hand enumerated'); } });
    p.gs.players = trap; p.gs.hands = trap;
    Object.defineProperty(p.gs, 'bottomCards', { get() { throw new Error('hidden bottom accessed'); } });
    Object.defineProperty(p.gs, 'visibleBottomCards', { get() { throw new Error('nonbanker bottom accessed'); } });
    solve(p);
    const state = solver.preparePublicState(p.player, p.gs);
    assert.ok(state && state.knownBottom === null);
    const plain = fixture(114001, 4, 1);
    assert.strictEqual(state.seed, solver.preparePublicState(plain.player, plain.gs).seed);
  });
  test('Stage111 determinism: three candidate means are bit-identical; end-to-end flag and telemetry', () => {
    const p = fixture(115001, 4, 0);
    const snapshots = Array.from({ length: 3 }, () => solve(p));
    for (const s of snapshots.slice(1)) assert.deepStrictEqual(s, snapshots[0]);
    const tel = {}, diagnostics = {};
    const options = { isVip: true, algoVersion: 'v5', worldCount: 1, maxThinkMs: 1000000,
      aiFlags: { tactics: true, fastEndgameSolver: true }, _telemetry: tel, fastEndgameDiagnostics: diagnostics };
    const hint = computeVipHint(p.player, p.gs, options);
    assert.strictEqual(rules.validatePlay(p.player.hand, hint.cardIds, p.gs).ok, true);
    assert.strictEqual(tel.fastEndgameAttempts, 1);
    assert.strictEqual(tel.fastEndgameSolved, 1);
    assert.strictEqual(diagnostics.worlds, 12);
    const botHint = getHintCards(p.player, p.gs, options);
    assert.strictEqual(rules.validatePlay(p.player.hand, botHint.cardIds, p.gs).ok, true);
    assert.strictEqual(tel.fastEndgameAttempts, 2);
    assert.strictEqual(resolveStage90Flags({}, { aiFlags: { fastEndgameSolver: true } }).fastEndgameSolver, true);
    assert.strictEqual(buildProductionEvalFlags().fastEndgameSolver, DEFAULT_AI_FLAGS.fastEndgameSolver);
    assert.strictEqual(ALL_OFF_AI_FLAGS.fastEndgameSolver, false);
    // benchmark adapter must carry the identical public aiFlags contract.
    const deal = { trumpSuit: 'spade', currentLevel: '3', bottomCards: [] };
    const state = { hands: Object.fromEntries(positions.map(pos => [pos, []])), roundPlays: [], playedHistory: [], idleScore: 0 };
    assert.strictEqual(buildAlignedDecisionGs(deal, state, 'top', 0, { fastEndgameSolver: true }).aiFlags.fastEndgameSolver, true);
  });
  test('Stage111 safe fallbacks: one/seven cards, invalid conservation, disabled switch and tactics', () => {
    const p = fixture(116001, 4, 1);
    assert.strictEqual(solver.solveFastEndgame(p.player, p.gs, baseline(p), { enabled: false }), null);
    for (const hand of [p.player.hand.slice(0, 1), [...p.player.hand, ...p.player.hand.slice(0, 3)]]) {
      assert.strictEqual(solver.solveFastEndgame({ ...p.player, hand }, p.gs, [], { enabled: true }), null);
    }
    assert.strictEqual(solver.solveFastEndgame(p.player, { ...p.gs, playedHistory: [] }, baseline(p), { enabled: true }), null);
    const bad = { ...p.gs, playedHistory: [...p.gs.playedHistory, { cards: Array(4).fill(p.player.hand[0]) }] };
    assert.strictEqual(solver.solveFastEndgame(p.player, bad, baseline(p), { enabled: true }), null);
    for (const aiFlags of [{ tactics: true, fastEndgameSolver: false }, { tactics: false, fastEndgameSolver: true }]) {
      const tel = {};
      computeVipHint(p.player, p.gs, { aiFlags, worldCount: 1, maxThinkMs: 1000000, _telemetry: tel });
      assert.strictEqual(tel.fastEndgameAttempts, undefined);
    }
  });
}
module.exports = { run, fixture };
