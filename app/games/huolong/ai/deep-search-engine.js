'use strict';
const fk = require('./fast-kernel');
const features = require('./nn-deep-features');
const { pickFastRolloutMove } = require('./fast-rollout');
const { buildSoftBeliefProfile, computeCardSeatWeight } = require('./soft-belief');
const POS = Object.freeze(['top', 'left', 'bottom', 'right']);
const DEEP_SEARCH_CONFIG = Object.freeze({ minHandCards: 4, maxScreenCands: 12, stage1Worlds: 12, stage1Tricks: 6,
  earlyExitGapPts: 22.0, eliteK: 4, stage2Worlds: 48, midTricks: 14, endgameDirectCards: 16,
  softBeliefStrength: 0.75, stage2RolloutWeight: 1.0, stage2MaxDeltaClip: 45.0, stage2SoftBudgetMs: 40, minStage2Worlds: 16 });
function mix(h, v) { return Math.imul(h ^ (v | 0), 16777619) >>> 0; }
function prng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function cardsOf(c) { return Array.isArray(c) ? c : c && (c.cards || (c.cand && c.cand.cards)); }
// Additional public sampler API supports independent legality/CRN audits without exposing real hands.
function createPublicSampler(ctx, config = DEEP_SEARCH_CONFIG) {
  const { gs, mySeat, hand, belief } = ctx, m = ctx.meta || fk.createKernelMeta(gs.trumpSuit, gs.currentLevel ?? gs.trumpRank);
  const c = features.encodeDeepState(gs, mySeat, hand, belief, m, new Float32Array(224));
  const cur = Array.isArray(gs.currentTrick) ? gs.currentTrick : (gs.currentTrick && gs.currentTrick.plays) || gs.roundPlays || [];
  const current = Int32Array.from(cur.map(p => fk.cardsToMoveCode(p.cards)));
  const leader = cur.length ? (Number.isInteger(cur[0].seat) ? cur[0].seat : POS.indexOf(cur[0].position)) : mySeat;
  if (leader < 0 || ((leader + cur.length) & 3) !== mySeat) throw Error('Invalid public turn order');
  const profile = Object.freeze({ ...buildSoftBeliefProfile(gs, mySeat, belief, m.trumpSuit, m.levelRank), strength: Math.max(0, Math.min(1, config.softBeliefStrength)) });
  const need = new Int16Array(5), pool = new Uint8Array(162), scarcity = new Uint8Array(5);
  let total = 0, fingerprint = mix(2166136261, mySeat);
  for (let id = 0; id < 54; id++) {
    const n = 3 - c.myCounts[id] - c.playedCounts[id] - c.bottomCounts[id];
    if (n < 0) throw Error('Invalid public card multiplicity');
    for (let k = 0; k < n; k++) pool[total++] = id;
    fingerprint = mix(mix(fingerprint, c.myCounts[id]), c.playedCounts[id]);
  }
  need[4] = mySeat === c.dealerSeat ? 0 : 6;
  for (let s = 0; s < 4; s++) {
    if (s === mySeat) continue;
    const counts = gs.seatHandCounts || gs.handCounts;
    const raw = counts && (Array.isArray(counts) ? counts[s] : counts[POS[s]] ?? counts[s]);
    need[s] = raw == null ? hand.length - (cur.some(p => (Number.isInteger(p.seat) ? p.seat : POS.indexOf(p.position)) === s) ? c.leadLen : 0) : Number(raw);
    if (!Number.isInteger(Number(raw ?? need[s])) || need[s] < 0 || need[s] > 39) throw Error('Invalid public hand count');
  }
  if (need.reduce((a, b) => a + b, 0) !== total) throw Error('Public remaining count mismatch');
  for (let su = 0; su < 5; su++) for (let s = 0; s < 5; s++) if (need[s] && (s === 4 || !c.voids[s * 5 + su])) scarcity[su]++;
  for (const code of current) fingerprint = mix(fingerprint, code);
  for (const v of c.voids) fingerprint = mix(fingerprint, v);
  fingerprint = mix(mix(fingerprint, m.trumpSuitIdx), m.levelIdx);
  const hands = Array.from({ length: 4 }, () => new Uint8Array(54)), bottom = new Uint8Array(54), remainingSlots = new Int16Array(need);
  const parent = new Int8Array(5), displaced = new Int16Array(5), queue = new Int8Array(5), weights = new Float64Array(5), active = pool.subarray(0, total);
  const initialPool = new Uint8Array(active);
  const allowed = (s, id) => s === 4 || !c.voids[s * 5 + m.effSuit[id]];
  const countsAt = s => s === 4 ? bottom : hands[s];
  let repairs = 0;
  function repair(id) {
    parent.fill(-1); let head = 0, tail = 0, found = -1;
    for (let s = 0; s < 5; s++) if (need[s] && allowed(s, id)) { parent[s] = -2; queue[tail++] = s; }
    while (head < tail && found < 0) {
      const from = queue[head++], h = countsAt(from);
      for (let to = 0; to < 5 && found < 0; to++) if (need[to] && parent[to] === -1) {
        for (let cid = 0; cid < 54; cid++) if (h[cid] && allowed(to, cid)) {
          parent[to] = from; displaced[to] = cid; queue[tail++] = to;
          if (remainingSlots[to]) found = to;
          break;
        }
      }
    }
    if (found < 0) throw Error('Infeasible public void/capacity constraints');
    remainingSlots[found]--;
    while (parent[found] !== -2) {
      const from = parent[found], cid = displaced[found]; countsAt(from)[cid]--; countsAt(found)[cid]++; found = from;
    }
    countsAt(found)[id]++; repairs++;
  }
  function sample(worldIdx) {
    const random = prng(mix(fingerprint, worldIdx));
    active.set(initialPool);
    for (let s = 0; s < 4; s++) hands[s].fill(0);
    hands[mySeat].set(c.myCounts); bottom.set(c.bottomCounts); remainingSlots.set(need); repairs = 0;
    for (let i = total - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)), v = pool[i]; pool[i] = pool[j]; pool[j] = v; }
    active.sort((a, b) => scarcity[m.effSuit[a]] - scarcity[m.effSuit[b]]);
    for (let i = 0; i < total; i++) {
      const id = pool[i], su = m.effSuit[id]; let sum = 0;
      for (let s = 0; s < 5; s++) {
        weights[s] = !remainingSlots[s] || !allowed(s, id) ? 0 : remainingSlots[s] * (s === 4 ? 1 : computeCardSeatWeight(profile, s, id, su, m.power[id], false));
        sum += weights[s];
      }
      if (!(sum > 0)) { repair(id); continue; }
      let pick = random() * sum, target = -1;
      for (let s = 0; s < 5; s++) if (weights[s] > 0) { target = s; pick -= weights[s]; if (pick < 0) break; }
      countsAt(target)[id]++; remainingSlots[target]--;
    }
    if (remainingSlots.some(v => v !== 0)) throw Error('Incomplete world');
    return { hands, bottom, repairs, worldIdx };
  }
  return { sample, meta: m, publicContext: c, current, leader, profile, need, fingerprint, total, baseDefPts: Number.isFinite(gs.idleScore) ? gs.idleScore : 0 };
}
function createRolloutScratch() { return { hands: Array.from({ length: 4 }, () => new Uint8Array(54)), lens: new Int16Array(4), moves: new Int32Array(4), buffer: new Int32Array(256), terminal: false, bottomBonus: 0 }; }
// leafEvaluator sees sampled hands only and returns points in mySeat's signed perspective.
function scoreSampledWorld(sampler, world, candidate, tricks, scratch, leafEvaluator = null) {
  const { meta: m, publicContext: c, current, leader } = sampler, { hands, lens, moves, buffer } = scratch;
  for (let s = 0; s < 4; s++) { hands[s].set(world.hands[s]); lens[s] = s === c.mySeat ? c.handLen : sampler.need[s]; }
  moves.fill(0); moves.set(current); moves[current.length] = candidate;
  fk.applyMoveInPlace(hands[c.mySeat], candidate); lens[c.mySeat] -= fk.moveLen(candidate);
  for (let off = current.length + 1; off < 4; off++) {
    const s = (leader + off) & 3, code = pickFastRolloutMove(hands[s], moves, off, s, c.dealerSeat, lens[s], m, buffer);
    if (!code) throw Error('No legal rollout follow'); moves[off] = code; fk.applyMoveInPlace(hands[s], code); lens[s] -= fk.moveLen(code);
  }
  let res = fk.resolveTrickWinner(moves[0], moves[1], moves[2], moves[3], leader, m), winner = res & 3;
  const dec = c.dealerSeat & 1, isDef = (c.mySeat & 1) !== dec;
  let defPts = (winner & 1) !== dec ? res >>> 2 : 0, tc = 1, lastLeader = leader;
  while (lens[winner] && tc < tricks) {
    lastLeader = winner;
    for (let off = 0; off < 4; off++) {
      const s = (lastLeader + off) & 3, code = pickFastRolloutMove(hands[s], moves, off, s, c.dealerSeat, lens[s], m, buffer);
      if (!code) throw Error('No legal rollout move'); moves[off] = code; fk.applyMoveInPlace(hands[s], code); lens[s] -= fk.moveLen(code);
    }
    res = fk.resolveTrickWinner(moves[0], moves[1], moves[2], moves[3], lastLeader, m); winner = res & 3;
    if ((winner & 1) !== dec) defPts += res >>> 2; tc++;
  }
  scratch.terminal = lens[winner] === 0; scratch.bottomBonus = 0;
  if (scratch.terminal) { scratch.bottomBonus = fk.computeBottomBonus(moves[(winner - lastLeader) & 3], world.bottom, (winner & 1) !== dec, m); defPts += scratch.bottomBonus; }
  let value = isDef ? defPts : -defPts;
  if (!scratch.terminal && leafEvaluator) {
    const extra = leafEvaluator({ hands, bottom: world.bottom, declarerSeat: c.dealerSeat, leaderSeat: winner, curDefPts: (sampler.baseDefPts || 0) + defPts, trumpSuit: m.trumpSuit, trumpRank: m.levelRank, cardsLeft: lens[winner], meta: m });
    if (!Number.isFinite(extra)) throw Error('Invalid leaf evaluation'); value = isDef ? defPts + extra : -(defPts + extra);
  }
  return value;
}
function evaluateDeepSearch(ctx) {
  const cfg = { ...DEEP_SEARCH_CONFIG, ...(ctx.config || {}) }, n = ctx.candidates.length;
  const base = Float64Array.from(ctx.baseScores || new Float64Array(n));
  if (base.length !== n || base.some(v => !Number.isFinite(v))) throw Error('Invalid base scores');
  const scores = new Float64Array(base), direct = ctx.hand.length <= cfg.endgameDirectCards;
  const stats = { earlyExit: false, stage2Ran: false, worldsRun: 0, isEndgameDirect: direct, eliteCount: 0, softActive: false,
    stage1WorldsRun: 0, stage2WorldsRun: 0, stage2TerminalPaths: 0, stage2BottomPaths: 0, eliteIndices: [] };
  if (n <= 1 || ctx.hand.length < cfg.minHandCards) { stats.earlyExit = true; return { scores, stats }; }
  for (const k of ['maxScreenCands','stage1Worlds','stage1Tricks','eliteK','stage2Worlds','midTricks','minStage2Worlds']) if (!Number.isInteger(cfg[k]) || cfg[k] < 1) throw Error('Invalid config ' + k);
  const start = Date.now(), sampler = createPublicSampler(ctx, cfg), scratch = createRolloutScratch(), m = sampler.meta;
  stats.softActive = sampler.profile.strength > 0;
  const codes = Int32Array.from(ctx.candidates.map(c => fk.cardsToMoveCode(cardsOf(c))));
  for (const code of codes) if (!code || fk.moveCodeToCards(code, ctx.hand).length !== fk.moveLen(code) || (sampler.current.length ? !fk.isLegalFollowMove(sampler.publicContext.myCounts, sampler.current[0], code, m) : !fk.classifyMove(code, m))) throw Error('Invalid candidate');
  const ordered = Array.from({ length: n }, (_, i) => i).sort((a, b) => base[b] - base[a] || a - b), bestBase = ordered[0];
  let prior = null;
  if (ctx.priorScorer) { prior = ctx.priorScorer({ mySeat: ctx.mySeat, hand: ctx.hand, candidates: ctx.candidates, baseScores: base, meta: m }); if (!prior || prior.length !== n || Array.from(prior).some(v => !Number.isFinite(v))) throw Error('Invalid prior scores'); }
  const selection = prior ? ordered.slice().sort((a, b) => prior[b] - prior[a] || base[b] - base[a] || a - b) : ordered;
  const screen = selection.slice(0, Math.max(1, cfg.maxScreenCands));
  if (!screen.includes(bestBase)) screen[screen.length - 1] = bestBase;
  const q1 = new Float64Array(screen.length);
  for (let w = 0; w < cfg.stage1Worlds; w++) {
    const world = sampler.sample(w);
    for (let k = 0; k < screen.length; k++) q1[k] += scoreSampledWorld(sampler, world, codes[screen[k]], cfg.stage1Tricks, scratch, null);
  }
  let mean = 0; for (const v of q1) mean += v / (cfg.stage1Worlds * screen.length);
  for (let k = 0; k < screen.length; k++) scores[screen[k]] = base[screen[k]] + q1[k] / cfg.stage1Worlds - mean;
  const ranked = screen.slice().sort((a, b) => scores[b] - scores[a] || a - b), screened = new Set(screen);
  const screenFloor = Math.min(...screen.map(i => scores[i])) - 1.000001;
  for (let i = 0; i < n; i++) if (!screened.has(i)) scores[i] = Math.min(scores[i], screenFloor);
  stats.stage1WorldsRun = cfg.stage1Worlds; stats.worldsRun = cfg.stage1Worlds;
  if (screen.length <= 1 || scores[ranked[0]] - scores[ranked[1]] >= cfg.earlyExitGapPts || ctx.maxThinkMs <= 5) { stats.earlyExit = true; return { scores, stats }; }
  const elites = ranked.slice(0, Math.min(3, Math.max(0, cfg.eliteK - 1)));
  if (!elites.includes(bestBase)) elites.push(bestBase);
  for (const i of ranked) if (elites.length < cfg.eliteK && !elites.includes(i)) elites.push(i);
  const midTricks = ctx.leafEvaluator && cfg.leafMidTricksOverride > 0 ? cfg.leafMidTricksOverride : cfg.midTricks;
  const q2 = new Float64Array(elites.length), tricks = direct ? ctx.hand.length : midTricks, stage2Leaf = direct ? null : (ctx.leafEvaluator || null);
  const maxThink = ctx.maxThinkMs ?? cfg.stage2SoftBudgetMs;
  const budget = Math.min(cfg.stage2SoftBudgetMs, Math.max(0, maxThink - (Date.now() - start))), stage2Start = Date.now();
  let worlds = 0;
  for (let w = 0; w < cfg.stage2Worlds; w++) {
    const world = sampler.sample(w);
    for (let e = 0; e < elites.length; e++) {
      q2[e] += scoreSampledWorld(sampler, world, codes[elites[e]], tricks, scratch, stage2Leaf);
      if (scratch.terminal) stats.stage2TerminalPaths++; if (scratch.bottomBonus) stats.stage2BottomPaths++;
    }
    worlds++;
    if (maxThink < 99999 && worlds % 8 === 0 && worlds >= Math.min(cfg.minStage2Worlds, cfg.stage2Worlds) && Date.now() - stage2Start >= budget) break;
  }
  let qMean = 0, anchor = 0, baseMean = 0;
  for (let e = 0; e < elites.length; e++) { qMean += q2[e] / (worlds * elites.length); anchor += scores[elites[e]] / elites.length; baseMean += base[elites[e]] / elites.length; }
  for (let e = 0; e < elites.length; e++) scores[elites[e]] = anchor + 0.35 * (base[elites[e]] - baseMean) + Math.max(-cfg.stage2MaxDeltaClip, Math.min(cfg.stage2MaxDeltaClip, (q2[e] / worlds - qMean) * cfg.stage2RolloutWeight));
  const floor = Math.min(...elites.map(i => scores[i])) - 1.000001, eliteSet = new Set(elites);
  for (let i = 0; i < n; i++) if (!eliteSet.has(i)) scores[i] = Math.min(scores[i], floor);
  Object.assign(stats, { stage2Ran: true, worldsRun: worlds, stage2WorldsRun: worlds, eliteCount: elites.length, eliteIndices: elites });
  return { scores, stats };
}
module.exports = { DEEP_SEARCH_CONFIG, evaluateDeepSearch, createPublicSampler, createRolloutScratch, scoreSampledWorld };
