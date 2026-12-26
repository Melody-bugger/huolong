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
const config = solver.FAST_ENDGAME_CONFIG;
const { createSettlementHandlers } = require('../../../games/huolong/settlement');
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
	assert.strictEqual(diagnostics.worlds, 16);
	assert.strictEqual(diagnostics.roots[0], fk.cardsToMoveCode(position.player.hand.filter(c => ids.includes(c.id))));
	assert.ok(diagnostics.nodes <= 16 * diagnostics.roots.length * config.exactSafetyNodeBudget);
	for (const move of diagnostics.roots) {
		const cards = fk.moveCodeToCards(move, position.player.hand);
		assert.strictEqual((position.gs.roundPlays.length ? rules.validatePlay(position.player.hand, cards.map(c => c.id), position.gs) : rules.validateLead(cards)).ok, true);
	}
	if (result) {
		assert.strictEqual(rules.validatePlay(position.player.hand, result.cardIds, position.gs).ok, true);
		assert.ok(diagnostics.paired[diagnostics.chosenIndex].pass);
		assert.ok(diagnostics.means[diagnostics.chosenIndex] - diagnostics.means[0] >= 1.5);
	}
	return { result, diagnostics };
}

function run(test) {
	test('Stage111 three cards: joker retention or paired rejection', () => {
		const p = fixture(111094, 3, 0);
		const big = p.player.hand.find(c => c.jokerType === 'big');
		const { result, diagnostics } = solve(p, [big.id]);
		if (result) assert.ok(!result.cardIds.includes(big.id), 'replacement retains the big joker');
		else assert.ok(!diagnostics.paired.slice(1).some(g => g.pass), 'paired gate rejects the old replacement');
	});
	test('Stage111 two cards: trump retention and legal samples', () => {
		const p = fixture(112007, 2, 1);
		const main = p.player.hand.find(c => rules.isMainCard(c, 'spade', '3'));
		const { result, diagnostics } = solve(p, [main.id]);
		if (result) assert.ok(!result.cardIds.includes(main.id), 'replacement retains trump');
		else assert.ok(!diagnostics.paired.slice(1).some(g => g.pass));
		const publicState = solver.preparePublicState(p.player, p.gs);
		const world = solver.sampleWorld(publicState, () => 0.375);
		assert.strictEqual(world.bottom.reduce((a, b) => a + b), 6);
		const combined = new Uint8Array(world.bottom);
		for (let seat = 0; seat < 4; seat++) {
			assert.strictEqual(world.hands[seat].reduce((a, b) => a + b), publicState.sizes[seat]);
			for (let id = 0; id < 54; id++) combined[id] += world.hands[seat][id];
		}
		for (let id = 0; id < 54; id++) assert.ok(combined[id] <= 3);
	});
	test('Stage111 four cards: avoid points or gated fallback', () => {
		const p = fixture(113001, 4, 1);
		assert.ok(p);
		if (config.rolloutMaxCards >= 4) {
			const { result, diagnostics } = solve(p, ['0club5']);
			if (result) assert.ok(result.cardIds.every(id => rules.getCardScore(p.player.hand.find(c => c.id === id).value) === 0));
			else assert.ok(!diagnostics.paired.slice(1).some(g => g.pass));
			assert.ok(diagnostics.roots.length >= 1 && diagnostics.cutoffs >= 0);
		} else {
			const before = JSON.stringify(p);
			assert.strictEqual(solver.solveFastEndgame(p.player, p.gs, ['0club5'], { enabled: true }), null);
			assert.strictEqual(JSON.stringify(p), before);
			assert.strictEqual(rules.validatePlay(p.player.hand, ['0club5'], p.gs).ok, true);
		}
		assert.ok(fs.statSync(require.resolve('../../../games/huolong/ai/fast-endgame-solver')).size <= 18 * 1024);
		assert.ok(fs.statSync(__filename).size <= 14 * 1024);
	});
	test('Stage111 privacy: opponent hands and nonbanker bottom', () => {
		const p = fixture(114001, Math.min(4, config.rolloutMaxCards), 1);
		const trap = new Proxy({}, { get() { throw new Error('hidden hand accessed'); }, ownKeys() { throw new Error('hidden hand enumerated'); } });
		p.gs.players = trap; p.gs.hands = trap;
		Object.defineProperty(p.gs, 'bottomCards', { get() { throw new Error('hidden bottom accessed'); } });
		Object.defineProperty(p.gs, 'visibleBottomCards', { get() { throw new Error('nonbanker bottom accessed'); } });
		solve(p);
		const state = solver.preparePublicState(p.player, p.gs);
		assert.ok(state && state.knownBottom === null);
		const plain = fixture(114001, Math.min(4, config.rolloutMaxCards), 1);
		assert.strictEqual(state.seed, solver.preparePublicState(plain.player, plain.gs).seed);
	});
	test('Stage111 deterministic candidates and flag chain', () => {
		const p = fixture(115001, Math.min(4, config.rolloutMaxCards), 0);
		const snapshots = Array.from({ length: 3 }, () => solve(p));
		for (const s of snapshots.slice(1)) assert.deepStrictEqual(s, snapshots[0]);
		const tel = {}, diagnostics = {};
		const options = { isVip: true, algoVersion: 'v5', worldCount: 1, maxThinkMs: 1000000,
			aiFlags: { tactics: true, fastEndgameSolver: true }, _telemetry: tel, fastEndgameDiagnostics: diagnostics };
		const hint = computeVipHint(p.player, p.gs, options);
		assert.strictEqual(rules.validatePlay(p.player.hand, hint.cardIds, p.gs).ok, true);
		assert.strictEqual(tel.fastEndgameAttempts, 1);
		assert.strictEqual(tel.fastEndgameSolved, 1);
		assert.strictEqual(diagnostics.worlds, 16);
		const botHint = getHintCards(p.player, p.gs, options);
		assert.strictEqual(rules.validatePlay(p.player.hand, botHint.cardIds, p.gs).ok, true);
		assert.strictEqual(tel.fastEndgameAttempts, 2);
		assert.strictEqual(resolveStage90Flags({}, { aiFlags: { fastEndgameSolver: true } }).fastEndgameSolver, true);
		assert.strictEqual(buildProductionEvalFlags().fastEndgameSolver, DEFAULT_AI_FLAGS.fastEndgameSolver);
		assert.strictEqual(ALL_OFF_AI_FLAGS.fastEndgameSolver, false);
		const deal = { trumpSuit: 'spade', currentLevel: '3', bottomCards: [] };
		const state = { hands: Object.fromEntries(positions.map(pos => [pos, []])), roundPlays: [], playedHistory: [], idleScore: 0 };
		assert.strictEqual(buildAlignedDecisionGs(deal, state, 'top', 0, { fastEndgameSolver: true }).aiFlags.fastEndgameSolver, true);
	});
	test('Stage111 bounds, conservation and disabled fallbacks', () => {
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
	test('Stage112 paired filter: sample variance, SE, strict majority and zero variance', () => {
		const gate = solver.pairedGate;
		assert.strictEqual(gate(Array(16).fill(0)).pass, false);
		assert.strictEqual(gate(Array(16).fill(1)).pass, false);
		const constant = gate(Array(16).fill(2));
		assert.strictEqual(constant.pass, true);
		assert.strictEqual(constant.variance, 0);
		assert.strictEqual(constant.se, 0);
		assert.strictEqual(gate([20, 20, -1, -1, -1, -1, -1, -1]).pass, false);
		assert.strictEqual(gate([200, ...Array(15).fill(-1)]).pass, false);
		assert.strictEqual(gate([100, ...Array(14).fill(1), -90]).pass, false);
		const varied = gate([1, 3]);
		assert.strictEqual(varied.variance, 2);
		assert.strictEqual(varied.se, 1);
		assert.strictEqual(varied.pass, true);
		assert.strictEqual(gate([NaN, 2]).pass, false);
	});
	test('Stage112 terminal rollout: real settlement, zero-budget fallback, immutable inputs', () => {
		for (const size of [5, 3]) {
			const p = fixture(size === 5 ? 117002 : 117001, size, 0);
			const state = solver.preparePublicState(p.player, p.gs);
			const world = solver.sampleWorld(state, () => 0.625);
			const before = JSON.stringify({ p, world });
			const search = solver.createSearch(state, world);
			const roots = search.roots(fk.cardsToMoveCode(p.player.hand.filter(c => baseline(p).includes(c.id))));
			for (const root of roots) {
				const deck = rules.createDeck(), used = new Set(p.gs.playedHistory.flatMap(play => play.cards.map(c => c.id)));
				const materialize = counts => {
					const out = [];
					for (let id = 0; id < 54; id++) for (let n = 0; n < counts[id]; n++) {
						const card = deck.find(c => fk.cardToId(c) === id && !used.has(c.id));
						assert.ok(card); used.add(card.id); out.push(card);
					}
					return out;
				};
				const room = { players: world.hands.map((h, i) => ({ position: positions[i], name: `P${i}`, isBot: true, hand: materialize(h) })),
					persistent: { scores: [0, 0], teamLevels: ['3', '3'] }, gameState: { bankerIndex: 0, trumpSuit: 'spade', currentLevel: '3',
						bottomCards: materialize(world.bottom), idleScore: state.idleScore, roundPlays: [] } };
				room.gameState.roundPlays = state.current.map(play => ({ playerIndex: play.seat, cards: play.cards }));
				let event, terminal = false;
				const handlers = createSettlementHandlers({ GAME: 'huolong', userStore: {}, broadcastToRoom: (_id, msg) => { event = msg; },
					broadcastRoomList() {}, mapPlayersForClient: () => [], clearPlayTurnTimer() {}, schedulePlayTurnTimer() {}, executeAutoPlay() {} });
				const trace = step => {
					const gs = room.gameState;
					if (step.type === 'play') {
						const hand = room.players[step.seat].hand;
						const cards = fk.moveCodeToCards(step.move, hand);
						assert.strictEqual((gs.roundPlays.length ? rules.validatePlay(hand, cards.map(c => c.id), gs) : rules.validateLead(cards)).ok, true);
						const ids = new Set(cards.map(c => c.id));
						room.players[step.seat].hand = hand.filter(c => !ids.has(c.id));
						gs.roundPlays.push({ playerIndex: step.seat, cards });
					} else if (step.type === 'trick') {
						const oldTimer = global.setTimeout;
						global.setTimeout = () => 0;
						try { handlers.endRound(room, 'stage112'); } finally { global.setTimeout = oldTimer; }
						assert.strictEqual(event.winner, step.winner);
						assert.strictEqual(event.roundScore, step.points);
					} else {
						handlers.endGame(room, 'stage112');
						assert.strictEqual(event.type, 'gameEnd');
						assert.strictEqual(event.idleScore, step.idleScore);
						assert.strictEqual(event.kouDi, (step.winner & 1) === 1);
						assert.ok(room.players.every(player => player.hand.length === 0));
						terminal = true;
					}
				};
				const result = search.evaluate(root, size === 3 ? 0 : config.exactSafetyNodeBudget, trace);
				assert.ok(terminal && result.rollouts > 0);
				assert.strictEqual(result.value, -event.idleScore);
				if (size === 3) assert.ok(result.cutoffs > 0);
				assert.strictEqual(JSON.stringify({ p, world }), before);
			}
			if (size > config.rolloutMaxCards) assert.strictEqual(solver.solveFastEndgame(p.player, p.gs, baseline(p), { enabled: true }), null);
		}
	});
}
module.exports = { run, fixture };
