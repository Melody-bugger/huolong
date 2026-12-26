'use strict';
const fk = require('./fast-kernel');
const features = require('./nn-deep-features');
const { pickFastRolloutMove } = require('./fast-rollout');
const { buildSoftBeliefProfile, computeCardSeatWeight } = require('./soft-belief');

const POS = Object.freeze(['top', 'left', 'bottom', 'right']);
const DEEP_SEARCH_V2_CONFIG = Object.freeze({
  minHandCards: 4,
  maxScreenCands: 12,
  stage1Worlds: 12,
  stage1Tricks: 8,
  earlyExitGapPts: 24.0,
  eliteK: 5,
  stage2Worlds: 48,
  endgameDirectCards: 39,
  overtimeGapPts: 7.5,
  overtimeExtraWorlds: 48,
  softBeliefStrength: 0.80,
  stage2RolloutWeight: 1.0,
  stage2MaxDeltaClip: 55.0,
  earlyBaseWeight: 0.35,
  midBaseWeight: 0.20,
  lateBaseWeight: 0.10,
  stage2SoftBudgetMs: 55,
  overtimeSoftBudgetMs: 75,
  minStage2Worlds: 20
});

function mix(h, v) { return Math.imul(h ^ (v | 0), 16777619) >>> 0; }
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function cardsOf(c) { return Array.isArray(c) ? c : c && (c.cards || (c.cand && c.cand.cards)); }
function phaseSeed(fp, phase, worldIdx) {
  return mix(mix(fp, Math.imul((phase | 0) + 1, 0x9E3779B1)), worldIdx);
}
function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

function createPublicSamplerV2(ctx, config = DEEP_SEARCH_V2_CONFIG) {
  const { gs, mySeat, hand, belief } = ctx;
  const m = ctx.meta || fk.createKernelMeta(gs.trumpSuit, gs.currentLevel ?? gs.trumpRank);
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
      const from = parent[found], cid = displaced[found];
      countsAt(from)[cid]--; countsAt(found)[cid]++; found = from;
    }
    countsAt(found)[id]++; repairs++;
  }
  function sample(worldIdx, phase = 1) {
    const seed = phaseSeed(fingerprint, phase, worldIdx);
    const random = prng(seed);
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
    return { hands, bottom, repairs, worldIdx, phase, seed };
  }
  return { sample, meta: m, publicContext: c, current, leader, profile, need, fingerprint, total };
}

function createRolloutScratch() {
  return {
    hands: Array.from({ length: 4 }, () => new Uint8Array(54)),
    lens: new Int16Array(4),
    moves: new Int32Array(4),
    buffer: new Int32Array(256),
    terminal: false,
    bottomBonus: 0
  };
}

function scoreWorld(sampler, world, candidate, tricks, scratch) {
  const { meta: m, publicContext: c, current, leader } = sampler;
  const { hands, lens, moves, buffer } = scratch;
  for (let s = 0; s < 4; s++) { hands[s].set(world.hands[s]); lens[s] = s === c.mySeat ? c.handLen : sampler.need[s]; }
  moves.fill(0); moves.set(current); moves[current.length] = candidate;
  fk.applyMoveInPlace(hands[c.mySeat], candidate); lens[c.mySeat] -= fk.moveLen(candidate);
  for (let off = current.length + 1; off < 4; off++) {
    const s = (leader + off) & 3, code = pickFastRolloutMove(hands[s], moves, off, s, c.dealerSeat, lens[s], m, buffer);
    if (!code) throw Error('No legal rollout follow');
    moves[off] = code; fk.applyMoveInPlace(hands[s], code); lens[s] -= fk.moveLen(code);
  }
  let res = fk.resolveTrickWinner(moves[0], moves[1], moves[2], moves[3], leader, m), winner = res & 3;
  const dec = c.dealerSeat & 1, isDef = (c.mySeat & 1) !== dec;
  let defPts = (winner & 1) !== dec ? res >>> 2 : 0, tc = 1, lastLeader = leader;
  while (lens[winner] && tc < tricks) {
    lastLeader = winner;
    for (let off = 0; off < 4; off++) {
      const s = (lastLeader + off) & 3, code = pickFastRolloutMove(hands[s], moves, off, s, c.dealerSeat, lens[s], m, buffer);
      if (!code) throw Error('No legal rollout move');
      moves[off] = code; fk.applyMoveInPlace(hands[s], code); lens[s] -= fk.moveLen(code);
    }
    res = fk.resolveTrickWinner(moves[0], moves[1], moves[2], moves[3], lastLeader, m); winner = res & 3;
    if ((winner & 1) !== dec) defPts += res >>> 2;
    tc++;
  }
  scratch.terminal = lens[winner] === 0;
  scratch.bottomBonus = 0;
  if (scratch.terminal) {
    scratch.bottomBonus = fk.computeBottomBonus(moves[(winner - lastLeader) & 3], world.bottom, (winner & 1) !== dec, m);
    defPts += scratch.bottomBonus;
  }
  return isDef ? defPts : -defPts;
}

function evaluateDeepSearchV2(ctx) {
  const cfg = { ...DEEP_SEARCH_V2_CONFIG, ...(ctx.config || {}) };
  const n = ctx.candidates.length;
  const base = Float64Array.from(ctx.baseScores || new Float64Array(n));
  if (base.length !== n || base.some(v => !Number.isFinite(v))) throw Error('Invalid base scores');
  const scores = new Float64Array(base);
  const prior = ctx.priorScores == null ? null : Array.from(ctx.priorScores);
  if (prior && (prior.length !== n || prior.some(v => !Number.isFinite(v)))) throw Error('Invalid prior scores');
  const po = { screenPriorTopK: 2, protectPriorTop1: true, ...(ctx.priorOptions || {}) };
  if (prior && (!Number.isInteger(po.screenPriorTopK) || po.screenPriorTopK < 0 || po.screenPriorTopK > 2 || typeof po.protectPriorTop1 !== 'boolean')) throw Error('Invalid prior options');
  const priorOrder = prior && Array.from({ length: n }, (_, i) => i).sort((a, b) => prior[b] - prior[a] || a - b);
  const anchorW = ctx.hand.length > 24 ? cfg.earlyBaseWeight : (ctx.hand.length > 12 ? cfg.midBaseWeight : cfg.lateBaseWeight);
  const stats = {
    earlyExit: false, stage2Ran: false, stage2WorldsRun: 0,
    overtimeRan: false, overtimeWorldsRun: 0, overtimeFlipped: false,
    isFullGameDirect: true, eliteCount: 0, anchorW, priorProtectedInElite: false
  };
  if (n <= 1 || ctx.hand.length < cfg.minHandCards) { stats.earlyExit = true; return { scores, stats }; }

  const start = Date.now(), maxThink = ctx.maxThinkMs ?? cfg.overtimeSoftBudgetMs, useClock = maxThink < 99999;
  const sampler = createPublicSamplerV2(ctx, cfg), scratch = createRolloutScratch(), m = sampler.meta;
  const codes = Int32Array.from(ctx.candidates.map(c => fk.cardsToMoveCode(cardsOf(c))));
  for (const code of codes) {
    if (!code || fk.moveCodeToCards(code, ctx.hand).length !== fk.moveLen(code) ||
        (sampler.current.length ? !fk.isLegalFollowMove(sampler.publicContext.myCounts, sampler.current[0], code, m) : !fk.classifyMove(code, m))) {
      throw Error('Invalid candidate');
    }
  }

  // Stage 1: phase=1 coarse screen (12 x 8)
  const ordered = Array.from({ length: n }, (_, i) => i).sort((a, b) => base[b] - base[a] || a - b);
  const bestBase = ordered[0];
  const screen = ordered.slice(0, Math.max(1, cfg.maxScreenCands));
  if (!screen.includes(bestBase)) screen[screen.length - 1] = bestBase;
  if (prior && n > screen.length) {
    const keep = priorOrder.slice(0, Math.min(po.screenPriorTopK, screen.length - 1));
    for (const i of keep) if (!screen.includes(i)) {
      let k = screen.length - 1;
      while (k >= 0 && (keep.includes(screen[k]) || screen[k] === bestBase)) k--;
      if (k >= 0) screen[k] = i;
    }
  }
  const q1 = new Float64Array(screen.length);
  for (let w = 0; w < cfg.stage1Worlds; w++) {
    const world = sampler.sample(w, 1);
    for (let k = 0; k < screen.length; k++) q1[k] += scoreWorld(sampler, world, codes[screen[k]], cfg.stage1Tricks, scratch);
  }
  let mean1 = 0;
  for (const v of q1) mean1 += v / (cfg.stage1Worlds * screen.length);
  for (let k = 0; k < screen.length; k++) scores[screen[k]] = base[screen[k]] + q1[k] / cfg.stage1Worlds - mean1;
  const ranked = screen.slice().sort((a, b) => scores[b] - scores[a] || a - b);
  const screened = new Set(screen);
  const screenFloor = Math.min(...screen.map(i => scores[i])) - 1.000001;
  for (let i = 0; i < n; i++) if (!screened.has(i)) scores[i] = Math.min(scores[i], screenFloor);
  if (screen.length <= 1 || scores[ranked[0]] - scores[ranked[1]] >= cfg.earlyExitGapPts || maxThink <= 5) {
    stats.earlyExit = true;
    return { scores, stats };
  }

  // Stage 2: phase=2 Elite-5 x 48 full 39-trick exact 1x bottom capture
  const protect = prior && po.protectPriorTop1 && screened.has(priorOrder[0]) && cfg.eliteK >= 3;
  const elites = ranked.slice(0, Math.min(protect ? 3 : 4, Math.max(0, cfg.eliteK - 1)));
  if (!elites.includes(bestBase)) elites.push(bestBase);
  if (protect && !elites.includes(priorOrder[0]) && elites.length < cfg.eliteK) {
    elites.push(priorOrder[0]);
    stats.priorProtectedInElite = !ranked.slice(0, 4).includes(priorOrder[0]);
  }
  for (const i of ranked) if (elites.length < cfg.eliteK && !elites.includes(i)) elites.push(i);
  const E = elites.length, q2 = new Float64Array(E), rolloutTricks = ctx.hand.length;
  const s2Budget = Math.min(cfg.stage2SoftBudgetMs, Math.max(0, maxThink - (Date.now() - start))), s2Start = Date.now();
  let w2 = 0;
  for (let w = 0; w < cfg.stage2Worlds; w++) {
    const world = sampler.sample(w, 2);
    for (let e = 0; e < E; e++) q2[e] += scoreWorld(sampler, world, codes[elites[e]], rolloutTricks, scratch);
    w2++;
    if (useClock && w2 % 8 === 0 && w2 >= Math.min(cfg.minStage2Worlds, cfg.stage2Worlds) && Date.now() - s2Start >= s2Budget) break;
  }
  let q2Mean = 0, anchor = 0, baseMean = 0;
  for (let e = 0; e < E; e++) {
    q2Mean += q2[e] / (w2 * E);
    anchor += scores[elites[e]] / E;
    baseMean += base[elites[e]] / E;
  }
  for (let e = 0; e < E; e++) {
    scores[elites[e]] = anchor + anchorW * (base[elites[e]] - baseMean) + clamp((q2[e] / w2 - q2Mean) * cfg.stage2RolloutWeight, -cfg.stage2MaxDeltaClip, cfg.stage2MaxDeltaClip);
  }
  const floor2 = Math.min(...elites.map(i => scores[i])) - 1.000001, eliteSet = new Set(elites);
  for (let i = 0; i < n; i++) if (!eliteSet.has(i)) scores[i] = Math.min(scores[i], floor2);
  stats.stage2Ran = true; stats.stage2WorldsRun = w2; stats.eliteCount = E;

  // Stage 3: phase=3 Top-2 close-call 96-world overtime (zero-bias paired merge)
  const eOrder = Array.from({ length: E }, (_, e) => e).sort((a, b) => scores[elites[b]] - scores[elites[a]] || elites[a] - elites[b]);
  if (E >= 2 && scores[elites[eOrder[0]]] - scores[elites[eOrder[1]]] < cfg.overtimeGapPts) {
    const otCap = Math.min(cfg.overtimeSoftBudgetMs, maxThink);
    if (!useClock || Date.now() - start < otCap) {
      const e1 = eOrder[0], e2 = eOrder[1], idx1 = elites[e1], idx2 = elites[e2];
      const oldWinner = idx1;
      let s3Q1 = 0, s3Q2 = 0, w3 = 0;
      for (let w = 0; w < cfg.overtimeExtraWorlds; w++) {
        const world = sampler.sample(w, 3);
        s3Q1 += scoreWorld(sampler, world, codes[idx1], rolloutTricks, scratch);
        s3Q2 += scoreWorld(sampler, world, codes[idx2], rolloutTricks, scratch);
        w3++;
        if (useClock && w3 % 8 === 0 && Date.now() - start >= otCap) break;
      }
      if (w3 > 0) {
        const combinedPairDiff = (((q2[e1] / w2) - (q2[e2] / w2)) * w2 + ((s3Q1 / w3) - (s3Q2 / w3)) * w3) / (w2 + w3);
        const finalPairGap = anchorW * (base[idx1] - base[idx2]) + clamp(combinedPairDiff * cfg.stage2RolloutWeight, -cfg.stage2MaxDeltaClip, cfg.stage2MaxDeltaClip);
        const thirdBest = E >= 3 ? scores[elites[eOrder[2]]] : -Infinity;
        let pairMid = 0.5 * (scores[idx1] + scores[idx2]);
        const winFloor = thirdBest + 0.05;
        if (pairMid + 0.5 * Math.abs(finalPairGap) < winFloor) pairMid = winFloor - 0.5 * Math.abs(finalPairGap);
        scores[idx1] = pairMid + 0.5 * finalPairGap;
        scores[idx2] = pairMid - 0.5 * finalPairGap;
        const newWinner = scores[idx2] > scores[idx1] ? idx2 : idx1;
        stats.overtimeRan = true;
        stats.overtimeWorldsRun = w3;
        stats.overtimeFlipped = newWinner !== oldWinner;
      }
    }
  }
  return { scores, stats };
}

module.exports = { DEEP_SEARCH_V2_CONFIG, createPublicSamplerV2, evaluateDeepSearchV2 };
