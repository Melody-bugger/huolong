'use strict';
// Stage 111: public-information PIMC; bounded alpha-beta is NOT an exact solver.
const fk = require('./fast-kernel');
const { validateLead, validatePlay } = require('../rules');
const { getStage90Seats, canonicalCurrentTrick } = require('./card-utils');

const FAST_ENDGAME_CONFIG = Object.freeze({
  minCards: 2, maxCards: 6, worlds: 12, maxRootMoves: 8,
  worldNodeBudget: 420, maxInteriorLeadMoves: 6, maxInteriorFollowMoves: 6,
  minImproveMargin: 0.15, exactFullBranchCards: 3, liveMaxTimeMs: Infinity
});
const POSITIONS = ['top', 'left', 'bottom', 'right'];

function preparePublicState(player, gs, belief) {
  const hand = player && player.hand;
  if (!Array.isArray(hand) || hand.length < 2 || hand.length > 6 || !gs) return null;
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
  const poolCounts = new Int16Array(54).fill(3);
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
    if (--poolCounts[id] < 0) valid = false;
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
  // No access to gs.players or any opponent hand, even for counts.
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
  for (let id = 0; id < 54; id++) for (let n = 0; n < poolCounts[id]; n++) pool.push(id);
  const expected = sizes.reduce((a, b) => a + b, 0) - hand.length + (knownBottom ? 0 : 6);
  if (pool.length !== expected) return null;
  let seed = 2166136261;
  const hash = n => { seed = Math.imul(seed ^ n, 16777619) >>> 0; };
  for (let id = 0; id < 54; id++) { hash(poolCounts[id]); hash(knownBottom ? knownBottom[id] : 0); }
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
  // Exhaustive matching proved a conflict; relax at most ONE sampled card.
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

function createSearch(state, world, config) {
  const { meta, bankerSeat, mySeat } = state;
  const { hands, bottom } = world;
  const sizes = new Uint8Array(state.sizes);
  const trick = new Int32Array(4);
  for (let i = 0; i < state.current.length; i++) trick[i] = fk.cardsToMoveCode(state.current[i].cards);
  const moves = Array.from({ length: 28 }, () => new Int32Array(32));
  const priorities = Array.from({ length: 28 }, () => new Float64Array(32));
  const idleSign = (mySeat & 1) === (bankerSeat & 1) ? -1 : 1;
  let nodes = 0;
  let cutoffs = 0;
  let budget = 0;
  const isIdle = s => (s & 1) !== (bankerSeat & 1);
  function staticValue(score) {
    let trumpDiff = 0;
    for (let s = 0; s < 4; s++) for (let id = 0; id < 54; id++) {
      if (meta.isTrump[id]) trumpDiff += (isIdle(s) ? 1 : -1) * hands[s][id];
    }
    return idleSign * (score + trumpDiff * 0.8);
  }
  function winsNow(move, leader, off, seat) {
    const a = trick[0];
    const b = off === 1 ? move : trick[1];
    const c = off === 2 ? move : off < 2 ? a : trick[2];
    const d = off === 3 ? move : a;
    return (fk.resolveTrickWinner(a, b, c, d, leader, meta) & 3) === seat;
  }
  function priority(move, leader, off, seat) {
    const id = fk.moveC0(move);
    const len = fk.moveLen(move);
    const pts = fk.movePoints(move);
    const power = meta.power[id];
    if (!off) return meta.isTrump[id] * power / 100 + (len > 1 ? 140 + len * 10 : 0)
      + (!meta.isTrump[id] && id % 13 === 12 ? 100 : 0) - pts * 2 - power / 20000;
    const wins = winsNow(move, leader, off, seat);
    // Existing winner uses only the public prefix; padding lead ties cannot beat it.
    const oldWinner = fk.resolveTrickWinner(trick[0], off > 1 ? trick[1] : trick[0], off > 2 ? trick[2] : trick[0], trick[0], leader, meta) & 3;
    const partnerWinning = (oldWinner & 1) === (seat & 1);
    return wins ? 200 - power / 10000 - pts : partnerWinning ? pts * 5 - power / 10000 : -pts * 5 - power / 10000;
  }
  function generate(seat, leader, off, depth) {
    const buf = moves[depth];
    const ps = priorities[depth];
    const n = off ? fk.generateLegalFollowMoves(hands[seat], trick[0], meta, buf)
      : fk.generateLegalLeadMoves(hands[seat], meta, buf);
    for (let i = 0; i < n; i++) {
      const m = buf[i];
      const p = priority(m, leader, off, seat);
      let j = i;
      while (j > 0 && (ps[j - 1] < p || (ps[j - 1] === p && buf[j - 1] > m))) {
        ps[j] = ps[j - 1]; buf[j] = buf[j - 1]; j--;
      }
      ps[j] = p; buf[j] = m;
    }
    return n;
  }
  function search(seat, leader, off, score, depth, alpha, beta) {
    if (off === 4) {
      const wr = fk.resolveTrickWinner(trick[0], trick[1], trick[2], trick[3], leader, meta);
      const winner = wr & 3;
      if (isIdle(winner)) score += wr >>> 2;
      if (sizes[0] + sizes[1] + sizes[2] + sizes[3] === 0) {
        return idleSign * (score + fk.computeBottomBonus(trick[(winner - leader) & 3], bottom, isIdle(winner), meta));
      }
      seat = winner; leader = winner; off = 0;
    }
    if (nodes >= budget) { cutoffs++; return staticValue(score); }
    nodes++;
    let n = generate(seat, leader, off, depth);
    if (sizes[seat] > config.exactFullBranchCards) n = Math.min(n, off ? config.maxInteriorFollowMoves : config.maxInteriorLeadMoves);
    if (!n) return staticValue(score);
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
      const out = [baseline];
      const add = move => { if (move && !out.includes(move) && out.length < config.maxRootMoves) out.push(move); };
      const buf = moves[0];
      // Root coverage: strongest trump/type/ace, cheapest zero, winning extremes,
      // cheapest trump ruff; partner feeding is handled by priority's point term.
      for (let category = 0; category < 7; category++) {
        let chosen = 0, bestRank = -Infinity;
        for (let i = 0; i < n; i++) {
          const m = buf[i], id = fk.moveC0(m);
          const match = category === 0 ? !!meta.isTrump[id] : category === 1 ? fk.classifyMove(m) >= 2
            : category === 2 ? !meta.isTrump[id] && id % 13 === 12 : category === 3 ? fk.movePoints(m) === 0
              : state.current.length && winsNow(m, state.leader, state.current.length, mySeat) && (category !== 6 || meta.isTrump[id]);
          const rank = category === 1 ? fk.moveLen(m) * 10000 + meta.power[id]
            : category === 3 || category === 5 || category === 6 ? -meta.power[id] : meta.power[id];
          if (match && rank > bestRank) { chosen = m; bestRank = rank; }
        }
        add(chosen);
      }
      for (let i = 0; i < n; i++) add(buf[i]);
      return out;
    },
    evaluate(move, nodeBudget) {
      nodes = 0; cutoffs = 0; budget = nodeBudget;
      const off = state.current.length;
      const saved = trick[off];
      fk.applyMoveInPlace(hands[mySeat], move); sizes[mySeat] -= fk.moveLen(move); trick[off] = move;
      const value = search((mySeat + 1) & 3, state.leader, off + 1, state.idleScore, 0, -Infinity, Infinity);
      fk.undoMoveInPlace(hands[mySeat], move); sizes[mySeat] += fk.moveLen(move); trick[off] = saved;
      return { value, nodes, cutoffs };
    }
  };
}

function solveFastEndgame(player, gs, baselineIds, options = {}) {
  if (!options.enabled) return null;
  const telemetry = options._telemetry;
  const bump = (key, n = 1) => { if (telemetry) telemetry[key] = (telemetry[key] || 0) + n; };
  bump('fastEndgameAttempts');
  const state = preparePublicState(player, gs, options.belief);
  if (!state) { bump('fastEndgameInvalid'); return null; }
  const selected = new Set(baselineIds);
  const baselineCards = state.hand.filter(c => selected.has(c.id));
  const baseline = fk.cardsToMoveCode(baselineCards);
  const myCounts = fk.cardsToCounts(state.hand);
  const legal = move => state.current.length ? fk.isLegalFollowMove(myCounts, fk.cardsToMoveCode(state.current[0].cards), move, state.meta)
    : fk.classifyMove(move) !== fk.MOVE_TYPE.INVALID;
  if (!baseline || !legal(baseline)) return null;
  let seed = state.seed;
  const rng = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const config = FAST_ENDGAME_CONFIG;
  let roots;
  let sums;
  let totalNodes = 0, totalCutoffs = 0, relaxed = 0;
  for (let w = 0; w < config.worlds; w++) {
    const world = sampleWorld(state, rng);
    if (!world) { bump('fastEndgameSampleFailures'); return null; }
    const search = createSearch(state, world, config);
    if (!roots) { roots = search.roots(baseline); sums = new Float64Array(roots.length); }
    if (world.relaxed) relaxed++;
    const nodeBudget = Math.max(40, Math.floor(config.worldNodeBudget / roots.length));
    for (let r = 0; r < roots.length; r++) {
      const value = search.evaluate(roots[r], nodeBudget);
      sums[r] += value.value; totalNodes += value.nodes; totalCutoffs += value.cutoffs;
    }
  }
  const means = Array.from(sums, n => n / config.worlds);
  let best = 0;
  for (let i = 1; i < means.length; i++) if (means[i] > means[best]) best = i;
  bump('fastEndgameSolved'); bump('fastEndgameWorlds', config.worlds);
  bump('fastEndgameNodes', totalNodes); bump('fastEndgameCutoffs', totalCutoffs); bump('fastEndgameRelaxed', relaxed);
  const diagnostics = { seed: state.seed, roots, means, worlds: config.worlds, nodes: totalNodes,
    cutoffs: totalCutoffs, relaxedWorlds: relaxed, chosenIndex: best, baselineIndex: 0 };
  if (options.diagnostics) Object.assign(options.diagnostics, diagnostics);
  if (!best || means[best] - means[0] < config.minImproveMargin) return null;
  const cards = fk.moveCodeToCards(roots[best], state.hand);
  const checked = state.current.length ? validatePlay(state.hand, cards.map(c => c.id), gs) : validateLead(cards);
  if (cards.length !== fk.moveLen(roots[best]) || !legal(roots[best]) || !checked.ok) return null;
  bump('fastEndgameReplacements');
  return { cardIds: cards.map(c => c.id), diagnostics };
}

module.exports = { FAST_ENDGAME_CONFIG, preparePublicState, sampleWorld, solveFastEndgame };
