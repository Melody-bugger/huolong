'use strict';
// Stage112: public terminal PIMC; bounded search is approximate.
const fk = require('./fast-kernel');
const { validateLead, validatePlay } = require('../rules');
const { getStage90Seats, canonicalCurrentTrick } = require('./card-utils');
const FAST_ENDGAME_CONFIG = Object.freeze({
	minCards: 2, exactMaxCards: 3, rolloutMaxCards: 3, worlds: 16, maxRootMoves: 6,
	exactSafetyNodeBudget: 1200, minImproveMargin: 1.5, minPairedT: 1.0, requireWorldMajority: true
});
const POSITIONS = ['top', 'left', 'bottom', 'right'];
function preparePublicState(player, gs, belief) {
	const hand = player && player.hand;
	if (!Array.isArray(hand) || hand.length < 2 || hand.length > 5 || !gs) return null;
	const { mySeat, bankerSeat } = getStage90Seats(player, gs);
	if (mySeat < 0 || bankerSeat < 0) return null;
	const rank = gs.currentLevel ?? gs.trumpRank;
	const meta = fk.createKernelMeta(gs.trumpSuit, rank);
	const current = canonicalCurrentTrick(gs.roundPlays);
	if (current.length !== (gs.roundPlays || []).length || current.length > 3) return null;
	const leader = current.length ? current[0].seat : mySeat;
	if (((leader + current.length) & 3) !== mySeat) return null;
	const leadLen = current.length ? current[0].cards.length : 0;
	for (let i = 0; i < current.length; i++) {
		if (current[i].seat !== ((leader + i) & 3) || current[i].cards.length !== leadLen) return null;
	}
	const poolLeft = new Int16Array(54).fill(3);
	const seen = new Map();
	let valid = true;
	const consume = (card, dedup) => {
		const id = fk.cardToId(card);
		if (id < 0 || card.id === undefined) { valid = false; return; }
		if (seen.has(card.id)) {
			if (!dedup || seen.get(card.id) !== id) valid = false;
			return;
		}
		seen.set(card.id, id);
		if (--poolLeft[id] < 0) valid = false;
	};
	const voidMasks = new Uint8Array(4);
	const infer = plays => {
		if (!plays.length) return;
		const suit = meta.effSuit[fk.cardToId(plays[0].cards[0])];
		for (const p of plays.slice(1)) {
			const seat = p.position ? POSITIONS.indexOf(p.position) : p.seat;
			if (seat >= 0 && seat < 4 && p.cards.some(c => meta.effSuit[fk.cardToId(c)] !== suit)) voidMasks[seat] |= 1 << suit;
		}
	};
	let flatTrick = [];
	for (const entry of gs.playedHistory || []) {
		if (Array.isArray(entry.plays)) {
			for (const p of entry.plays) for (const c of p.cards || []) consume(c, true);
			infer(entry.plays);
		} else if (Array.isArray(entry.cards)) {
			for (const c of entry.cards) consume(c, true);
			flatTrick.push(entry);
			if (flatTrick.length === 4) { infer(flatTrick); flatTrick = []; }
		} else valid = false;
	}
	for (const p of current) for (const c of p.cards) consume(c, true);
	infer(current);
	for (const c of hand) consume(c, false);
	const sizes = new Uint8Array(4).fill(hand.length);
	for (const p of current) {
		if (hand.length < leadLen) return null;
		sizes[p.seat] -= leadLen;
	}
	for (let s = 0; s < 4; s++) {
		const counts = gs.handCounts;
		const count = counts && (Array.isArray(counts) ? counts[s] : counts[POSITIONS[s]]);
		if (count !== undefined && count !== sizes[s]) return null;
		const voids = belief && belief.voidSuits && belief.voidSuits[s];
		if (voids) for (const suit of voids) {
			const bucket = suit === 'TRUMP' || suit === '__main__' ? 4 : ['spade', 'heart', 'diamond', 'club'].indexOf(suit);
			if (bucket >= 0) voidMasks[s] |= 1 << bucket;
		}
	}
	let knownBottom = null;
	if (mySeat === bankerSeat) {
		const cards = gs.visibleBottomCards || gs.bottomCards;
		if (Array.isArray(cards) && cards.length === 6) {
			knownBottom = fk.cardsToCounts(cards);
			for (const c of cards) consume(c, false);
		}
	}
	if (!valid) return null;
	const pool = [];
	for (let id = 0; id < 54; id++) for (let n = 0; n < poolLeft[id]; n++) pool.push(id);
	const expected = sizes.reduce((a, b) => a + b, 0) - hand.length + (knownBottom ? 0 : 6);
	if (pool.length !== expected) return null;
	let seed = 2166136261;
	const hash = n => { seed = Math.imul(seed ^ n, 16777619) >>> 0; };
	for (let id = 0; id < 54; id++) { hash(poolLeft[id]); hash(knownBottom ? knownBottom[id] : 0); }
	for (const n of fk.cardsToCounts(hand)) hash(n);
	for (const n of sizes) hash(n);
	for (const n of voidMasks) hash(n);
	for (const p of current) { hash(p.seat); hash(fk.cardsToMoveCode(p.cards)); }
	for (const c of `${gs.trumpSuit}|${rank}`) hash(c.charCodeAt(0));
	hash(mySeat); hash(bankerSeat); hash(Number(gs.idleScore) || 0);
	return { hand, mySeat, bankerSeat, meta, current, leader, sizes, voidMasks,
		pool: Uint8Array.from(pool), knownBottom, seed, idleScore: Number(gs.idleScore) || 0 };
}
function sampleWorld(state, rng) {
	const { mySeat, sizes, pool, voidMasks, meta } = state;
	const cards = new Uint8Array(pool);
	for (let i = cards.length - 1; i > 0; i--) {
		const j = Math.floor(rng() * (i + 1));
		const c = cards[i]; cards[i] = cards[j]; cards[j] = c;
	}
	const seats = [];
	for (let s = 0; s < 4; s++) if (s !== mySeat) for (let n = 0; n < sizes[s]; n++) seats.push(s);
	if (!state.knownBottom) for (let n = 0; n < 6; n++) seats.push(4);
	const assignment = new Int16Array(seats.length);
	const seen = new Uint8Array(seats.length);
	let relaxedCard = -1;
	function augment(i) {
		const bucket = meta.effSuit[cards[i]];
		const start = cards.length ? (i + state.seed % cards.length) % cards.length : 0;
		for (let off = 0; off < seats.length; off++) {
			const slot = (start + off) % seats.length;
			const seat = seats[slot];
			if (seen[slot] || (i !== relaxedCard && seat < 4 && (voidMasks[seat] & (1 << bucket)))) continue;
			seen[slot] = 1;
			if (assignment[slot] < 0 || augment(assignment[slot])) { assignment[slot] = i; return true; }
		}
		return false;
	}
	const match = () => {
		assignment.fill(-1);
		for (let i = 0; i < cards.length; i++) {
			seen.fill(0);
			if (!augment(i)) return false;
		}
		return true;
	};
	let matched = match();
	// Relax one card only after exact matching fails.
	if (!matched) for (let i = 0; i < cards.length; i++) {
		relaxedCard = i;
		if (match()) { matched = true; break; }
	}
	if (!matched) return null;
	const hands = Array.from({ length: 4 }, () => new Uint8Array(54));
	fk.cardsToCounts(state.hand, hands[mySeat]);
	const bottom = state.knownBottom ? new Uint8Array(state.knownBottom) : new Uint8Array(54);
	for (let slot = 0; slot < seats.length; slot++) {
		const target = seats[slot] === 4 ? bottom : hands[seats[slot]];
		target[cards[assignment[slot]]]++;
	}
	return { hands, bottom, relaxed: relaxedCard >= 0 };
}
function createSearch(state, world, config = FAST_ENDGAME_CONFIG) {
	const { meta, bankerSeat, mySeat } = state;
	const { hands, bottom } = world;
	const sizes = new Uint8Array(state.sizes);
	const trick = new Int32Array(4);
	for (let i = 0; i < state.current.length; i++) trick[i] = fk.cardsToMoveCode(state.current[i].cards);
	const moves = Array.from({ length: 24 }, () => new Int32Array(32));
	const ranks = Array.from({ length: 24 }, () => new Float64Array(32));
	const rollHands = Array.from({ length: 4 }, () => new Uint8Array(54));
	const rollSizes = new Uint8Array(4), rollTrick = new Int32Array(4), rollMoves = new Int32Array(32);
	const idleSign = (mySeat & 1) === (bankerSeat & 1) ? -1 : 1;
	const isIdle = s => (s & 1) !== (bankerSeat & 1);
	let nodes = 0, cutoffs = 0, budget = 0, rollouts = 0, activeTrace;
	function prefixWin(t, leader, off, move) {
		return fk.resolveTrickWinner(t[0], off === 1 ? move : t[1],
			off === 2 ? move : off < 2 ? t[0] : t[2], off === 3 ? move : t[0], leader, meta) & 3;
	}
	function priority(move, leader, off, seat, lens, t) {
		const id = fk.moveC0(move), len = fk.moveLen(move), pts = fk.movePoints(move), power = meta.power[id];
		const lastTrick = lens[seat] === (off ? fk.moveLen(t[0]) : len);
		if (!off) {
			if (lastTrick) return 2000 + len * 100 + power / 100;
			const nonMain = !meta.isTrump[id], zero = pts === 0;
			return (nonMain && zero && id % 13 === 12 ? 700 : nonMain && zero && len > 1 ? 600
				: nonMain && zero ? 400 : zero ? 100 : nonMain ? 50 : 0) - pts * 8 - power / 100;
		}
		const oldWinner = prefixWin(t, leader, off, t[0]);
		const teamWins = (oldWinner & 1) === (seat & 1);
		const wins = prefixWin(t, leader, off, move) === seat;
		let tablePoints = 0;
		for (let i = 0; i < off; i++) tablePoints += fk.movePoints(t[i]);
		if (teamWins) {
			const secure = off === 3 || meta.power[fk.moveC0(t[(oldWinner - leader) & 3])] >= 10000;
			return (wins ? -30 : 100) + pts * (secure ? 30 : tablePoints >= 15 ? 12 : 5) - power / 10000;
		}
		if (wins) return (lastTrick ? 2000 : tablePoints > 0 ? 500 + tablePoints * 10 : 50) - power / 100 - pts;
		return -pts * (tablePoints ? 20 : 10) - power / 10000;
	}
	function generate(seat, leader, off, depth) {
		const buf = moves[depth], ps = ranks[depth];
		const n = off ? fk.generateLegalFollowMoves(hands[seat], trick[0], meta, buf)
			: fk.generateLegalLeadMoves(hands[seat], meta, buf);
		for (let i = 0; i < n; i++) {
			const m = buf[i], p = priority(m, leader, off, seat, sizes, trick);
			let j = i;
			while (j > 0 && (ps[j - 1] < p || (ps[j - 1] === p && buf[j - 1] > m))) {
				ps[j] = ps[j - 1]; buf[j] = buf[j - 1]; j--;
			}
			ps[j] = p; buf[j] = m;
		}
		return n;
	}
	// Rollout snapshots never mutate search hands.
	function rollout(seat, leader, off, score, trace) {
		for (let s = 0; s < 4; s++) rollHands[s].set(hands[s]);
		rollSizes.set(sizes); rollTrick.set(trick);
		for (let step = 0; step < 25; step++) {
			if (off === 4) {
				const wr = fk.resolveTrickWinner(...rollTrick, leader, meta), winner = wr & 3;
				if (isIdle(winner)) score += wr >>> 2;
				if (trace) trace({ type: 'trick', leader, moves: Array.from(rollTrick), winner, points: wr >>> 2 });
				if (rollSizes.reduce((a, b) => a + b, 0) === 0) {
					const bonus = fk.computeBottomBonus(rollTrick[(winner - leader) & 3], bottom, isIdle(winner), meta);
					rollouts++;
					if (trace) trace({ type: 'terminal', winner, idleScore: score + bonus, bonus });
					return idleSign * (score + bonus);
				}
				seat = winner; leader = winner; off = 0;
			}
			const n = off ? fk.generateLegalFollowMoves(rollHands[seat], rollTrick[0], meta, rollMoves)
				: fk.generateLegalLeadMoves(rollHands[seat], meta, rollMoves);
			if (!n) throw new Error('Stage112 illegal rollout');
			let best = 0, bestP = -Infinity;
			for (let i = 0; i < n; i++) {
				const p = priority(rollMoves[i], leader, off, seat, rollSizes, rollTrick);
				if (p > bestP || (p === bestP && rollMoves[i] < rollMoves[best])) { best = i; bestP = p; }
			}
			const move = rollMoves[best];
			if (trace) trace({ type: 'play', seat, leader, off, move, hand: new Uint8Array(rollHands[seat]), lead: off ? rollTrick[0] : 0 });
			fk.applyMoveInPlace(rollHands[seat], move); rollSizes[seat] -= fk.moveLen(move); rollTrick[off] = move;
			seat = (seat + 1) & 3; off++;
		}
		throw new Error('Stage112 rollout card bound');
	}
	function search(seat, leader, off, score, depth, alpha, beta) {
		if (off === 4) {
			const wr = fk.resolveTrickWinner(...trick, leader, meta), winner = wr & 3;
			if (isIdle(winner)) score += wr >>> 2;
			if (sizes.reduce((a, b) => a + b, 0) === 0) return idleSign * (score
				+ fk.computeBottomBonus(trick[(winner - leader) & 3], bottom, isIdle(winner), meta));
			seat = winner; leader = winner; off = 0;
		}
		if (nodes >= budget) { cutoffs++; return rollout(seat, leader, off, score, activeTrace); }
		nodes++;
		const n = generate(seat, leader, off, depth);
		if (!n) throw new Error('Stage112 illegal branch');
		const maximize = (seat & 1) === (mySeat & 1);
		let best = maximize ? -Infinity : Infinity;
		const saved = trick[off];
		for (let i = 0; i < n; i++) {
			const move = moves[depth][i];
			fk.applyMoveInPlace(hands[seat], move); sizes[seat] -= fk.moveLen(move); trick[off] = move;
			const value = search((seat + 1) & 3, leader, off + 1, score, depth + 1, alpha, beta);
			fk.undoMoveInPlace(hands[seat], move); sizes[seat] += fk.moveLen(move); trick[off] = saved;
			best = maximize ? Math.max(best, value) : Math.min(best, value);
			if (maximize) alpha = Math.max(alpha, best); else beta = Math.min(beta, best);
			if (alpha >= beta) break;
		}
		return best;
	}
	return {
		roots(baseline) {
			const n = generate(mySeat, state.leader, state.current.length, 0);
			const out = [baseline], buf = moves[0];
			const add = m => { if (m && !out.includes(m) && out.length < config.maxRootMoves) out.push(m); };
			for (let category = 0; category < 6; category++) {
				let chosen = 0, bestRank = -Infinity;
				for (let i = 0; i < n; i++) {
					const m = buf[i], id = fk.moveC0(m);
					const match = category === 0 ? !!meta.isTrump[id] : category === 1 ? fk.classifyMove(m) >= 2
						: category === 2 ? !meta.isTrump[id] && id % 13 === 12 : category === 3 ? fk.movePoints(m) === 0
							: state.current.length && prefixWin(trick, state.leader, state.current.length, m) === mySeat;
					const rank = category === 1 ? fk.moveLen(m) * 10000 + meta.power[id]
						: category === 3 || category === 5 ? -meta.power[id] : meta.power[id];
					if (match && rank > bestRank) { chosen = m; bestRank = rank; }
				}
				add(chosen);
			}
			for (let i = 0; i < n; i++) add(buf[i]);
			return out;
		},
		evaluate(move, limit = config.exactSafetyNodeBudget, trace) {
			nodes = 0; cutoffs = 0; rollouts = 0; budget = limit; activeTrace = trace;
			const off = state.current.length, saved = trick[off];
			if (trace) trace({ type: 'play', seat: mySeat, leader: state.leader, off, move,
				hand: new Uint8Array(hands[mySeat]), lead: off ? trick[0] : 0 });
			fk.applyMoveInPlace(hands[mySeat], move); sizes[mySeat] -= fk.moveLen(move); trick[off] = move;
			let value;
			try {
				value = state.hand.length <= config.exactMaxCards
					? search((mySeat + 1) & 3, state.leader, off + 1, state.idleScore, 0, -Infinity, Infinity)
					: rollout((mySeat + 1) & 3, state.leader, off + 1, state.idleScore, trace);
			} finally {
				fk.undoMoveInPlace(hands[mySeat], move); sizes[mySeat] += fk.moveLen(move); trick[off] = saved;
			}
			return { value, nodes, cutoffs, rollouts };
		}
	};
}
// Paired sample variance, SE and majority.
function pairedGate(diffs, config = FAST_ENDGAME_CONFIG) {
	const n = diffs.length;
	if (n < 2 || !diffs.every(Number.isFinite)) return { pass: false };
	let sum = 0, wins = 0, losses = 0;
	for (const d of diffs) { sum += d; if (d > 0) wins++; else if (d < 0) losses++; }
	const mean = sum / n;
	let sq = 0;
	for (const d of diffs) sq += (d - mean) ** 2;
	const variance = sq / (n - 1), se = Math.sqrt(variance / n);
	const positive = se <= 1e-12 ? mean > 0 : mean >= config.minPairedT * se;
	return { mean, variance, se, wins, losses,
		pass: mean >= config.minImproveMargin && positive && (!config.requireWorldMajority || wins > losses) };
}
function solveFastEndgame(player, gs, baselineIds, options = {}) {
	if (!options.enabled || !player || !Array.isArray(player.hand) || player.hand.length < FAST_ENDGAME_CONFIG.minCards
		|| player.hand.length > FAST_ENDGAME_CONFIG.rolloutMaxCards) return null;
	const telemetry = options._telemetry;
	const bump = (key, n = 1) => { if (telemetry) telemetry[key] = (telemetry[key] || 0) + n; };
	const h = `stage112_h${player.hand.length}_`;
	bump(h + 'calls');
	bump('fastEndgameAttempts');
	const state = preparePublicState(player, gs, options.belief);
	if (!state) { bump('fastEndgameInvalid'); return null; }
	const selected = new Set(baselineIds), baseCards = state.hand.filter(c => selected.has(c.id));
	const baseline = fk.cardsToMoveCode(baseCards), myCounts = fk.cardsToCounts(state.hand);
	const legal = move => state.current.length ? fk.isLegalFollowMove(myCounts, fk.cardsToMoveCode(state.current[0].cards), move, state.meta)
		: fk.classifyMove(move) !== fk.MOVE_TYPE.INVALID;
	if (!baseline || !legal(baseline)) return null;
	let seed = state.seed;
	const rng = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
	const config = FAST_ENDGAME_CONFIG;
	let roots, sums, values;
	let totalNodes = 0, totalCutoffs = 0, relaxed = 0, rollouts = 0;
	for (let w = 0; w < config.worlds; w++) {
		const world = sampleWorld(state, rng);
		if (!world) { bump('fastEndgameSampleFailures'); return null; }
		const search = createSearch(state, world, config);
		if (!roots) { roots = search.roots(baseline); sums = new Float64Array(roots.length); values = roots.map(() => []); }
		if (world.relaxed) relaxed++;
		for (let r = 0; r < roots.length; r++) {
			const result = search.evaluate(roots[r]);
			sums[r] += result.value; values[r].push(result.value);
			totalNodes += result.nodes; totalCutoffs += result.cutoffs; rollouts += result.rollouts;
		}
	}
	const means = Array.from(sums, n => n / config.worlds);
	const paired = values.map(row => pairedGate(row.map((v, i) => v - values[0][i]), config));
	let best = 0;
	for (let i = 1; i < means.length; i++) if (paired[i].pass && means[i] > means[best]) best = i;
	bump('fastEndgameSolved'); bump('fastEndgameWorlds', config.worlds); bump('fastEndgameNodes', totalNodes);
	bump('fastEndgameCutoffs', totalCutoffs); bump('fastEndgameRelaxed', relaxed);
	bump(h + 'nodes', totalNodes); bump(h + 'cutoffs', totalCutoffs);
	bump(h + 'cutoffCalls', totalCutoffs > 0 ? 1 : 0);
	bump('stage112_terminalRollouts', rollouts);
	bump('stage112_gateRejected', best ? 0 : 1);
	const diagnostics = { seed: state.seed, roots, means, worlds: config.worlds, nodes: totalNodes,
		cutoffs: totalCutoffs, rollouts, paired, worldValues: values,
		relaxedWorlds: relaxed, chosenIndex: best, baselineIndex: 0 };
	if (options.diagnostics) Object.assign(options.diagnostics, diagnostics);
	if (!best) return null;
	const cards = fk.moveCodeToCards(roots[best], state.hand);
	const checked = state.current.length ? validatePlay(state.hand, cards.map(c => c.id), gs) : validateLead(cards);
	if (cards.length !== fk.moveLen(roots[best]) || !legal(roots[best]) || !checked.ok) return null;
	bump('fastEndgameReplacements');
	bump(h + 'changed');
	return { cardIds: cards.map(c => c.id), diagnostics };
}
module.exports = { FAST_ENDGAME_CONFIG, preparePublicState, sampleWorld, createSearch, pairedGate, solveFastEndgame };
