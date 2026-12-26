'use strict';
const fk = require('./fast-kernel');
const { pickFastRolloutMove } = require('./fast-rollout');
const DEEP_BOTTOM_CONFIG = Object.freeze({
  maxCandidates: 24, stage1Worlds: 16, eliteK: 6, stage2Worlds: 64,
  earlyExitGapPts: 14.0, minGainOverBaselinePts: 4.0,
  bottomCaptureRiskWeight: 0.35, softBudgetMs: 80, minStage2Worlds: 24
});
function fnvMix(h, v) { return Math.imul(h ^ (v | 0), 16777619) >>> 0; }
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function mapBaselineMask(hand, baseCards, ids, k) {
  const n = hand.length, mask = new Uint8Array(n);
  if (!Array.isArray(baseCards) || baseCards.length !== k) return null;
  for (let b = 0; b < k; b++) {
    const bc = baseCards[b];
    if (!bc) return null;
    let hit = -1;
    if (bc.id !== undefined && bc.id !== null) {
      for (let i = 0; i < n; i++) if (!mask[i] && hand[i] && hand[i].id === bc.id) { hit = i; break; }
    }
    if (hit < 0) {
      const cid = fk.cardToId(bc);
      if (cid < 0) return null;
      for (let i = 0; i < n; i++) if (!mask[i] && ids[i] === cid) { hit = i; break; }
    }
    if (hit < 0) return null;
    mask[hit] = 1;
  }
  return mask;
}
function maskToCounts(mask, ids, out) {
  out.fill(0);
  for (let i = 0; i < mask.length; i++) if (mask[i]) out[ids[i]]++;
}
function countsSignature(cnt) {
  let sig = '';
  for (let id = 0; id < 54; id++) if (cnt[id]) sig += id + ':' + cnt[id] + ',';
  return sig;
}
function countBottomPts(cnt, pts) {
  let sum = 0;
  for (let id = 0; id < 54; id++) if (cnt[id]) sum += cnt[id] * pts[id];
  return sum;
}
function countVoidedSideSuits(totalSideCnt, ids, mask, effSuit) {
  let v = 0;
  for (let su = 0; su < 4; su++) {
    if (!totalSideCnt[su]) continue;
    let bCnt = 0;
    for (let i = 0; i < mask.length; i++) if (mask[i] && effSuit[ids[i]] === su) bCnt++;
    if (bCnt === totalSideCnt[su]) v++;
  }
  return v;
}
function pickTopK(n, k, scores, outMask) {
  outMask.fill(0);
  for (let p = 0; p < k; p++) {
    let bi = -1, bv = 1e18;
    for (let i = 0; i < n; i++) if (!outMask[i] && scores[i] < bv) { bv = scores[i]; bi = i; }
    if (bi < 0) return false;
    outMask[bi] = 1;
  }
  return true;
}
function resolveBaseline(hand, trumpSuit, trumpRank, k, explicit) {
  if (Array.isArray(explicit) && explicit.length === k) return explicit;
  try {
    const res = require('../ai-tactics').chooseOptimalBottom(hand, {
      trumpSuit, trumpRank, bottomCount: k,
      tacticsBottomOptimizer: true, tacticsBottomSafeGuard: true,
      fastBottomSearch: false, disableBottomSearch: true
    });
    if (res && Array.isArray(res.cards) && res.cards.length === k) return res.cards;
  } catch (_e) { /* fallback */ }
  return hand.slice(0, k);
}
function generateBottomCandidates(hand, meta, baseMask, cfg, k = 6) {
  const n = hand.length, maxCands = cfg.maxCandidates;
  const { isTrump: T, effSuit: E, power: P, points: PT } = meta;
  const ids = new Int8Array(n), idCnt = new Uint8Array(54), sCnt = new Uint8Array(5);
  for (let i = 0; i < n; i++) {
    const cid = fk.cardToId(hand[i]);
    if (cid < 0) throw Error('Invalid card in hand45');
    ids[i] = cid; idCnt[cid]++; sCnt[E[cid]]++;
  }
  const sideOrder = [0, 1, 2, 3].filter(s => sCnt[s] > 0).sort((a, b) => sCnt[a] - sCnt[b] || a - b);
  const s1 = sideOrder[0] ?? -1, s2 = sideOrder[1] ?? -1, s3 = sideOrder[2] ?? -1;
  const masks = [], counts = [], bottomPts = [], protos = [], seen = new Set();
  const tmpMask = new Uint8Array(n), tmpCnt = new Uint8Array(54), scores = new Float64Array(n);
  const addMask = (m, proto) => {
    if (masks.length >= maxCands) return false;
    maskToCounts(m, ids, tmpCnt);
    const sig = countsSignature(tmpCnt);
    if (seen.has(sig)) return false;
    seen.add(sig);
    masks.push(new Uint8Array(m)); counts.push(new Uint8Array(tmpCnt));
    bottomPts.push(countBottomPts(tmpCnt, PT)); protos.push(proto);
    return true;
  };
  addMask(baseMask, 0); // P0: mandatory baseline anchor
  const pushScored = (proto, fn) => {
    if (masks.length >= maxCands) return;
    for (let i = 0; i < n; i++) {
      const cid = ids[i];
      scores[i] = fn(cid, T[cid], E[cid], P[cid], PT[cid], idCnt[cid], sCnt[E[cid]], i);
    }
    if (pickTopK(n, k, scores, tmpMask)) addMask(tmpMask, proto);
  };
  const isA = (cid, tr) => !tr && cid % 13 === 12;
  const isK = (cid, tr) => !tr && cid % 13 === 11;
  // P1: shortest side suit voiding (wipe, keep A/pairs, double void)
  if (s1 >= 0) {
    pushScored(1, (c, tr, es, pw, pt, mu, sl, i) => (tr ? 1e7 + pw : 0) + (es === s1 ? -1e5 : sl * 2000) + pw + i * 1e-4);
    pushScored(1, (c, tr, es, pw, pt, mu, sl, i) => (tr ? 1e7 + pw : 0) + (es === s1 ? (isA(c, tr) ? 5e4 : mu >= 2 ? 2e4 : -1e5) : sl * 2000) + pw + i * 1e-4);
  }
  if (s1 >= 0 && s2 >= 0 && sCnt[s1] + sCnt[s2] <= k) {
    pushScored(1, (c, tr, es, pw, pt, mu, sl, i) => (tr ? 1e7 + pw : 0) + (es === s1 || es === s2 ? -2e5 : sl * 2000) + pw + i * 1e-4);
    pushScored(1, (c, tr, es, pw, pt, mu, sl, i) => (tr ? 1e7 + pw : 0) + (es === s1 || es === s2 ? (isA(c, tr) ? 3e4 : -2e5) : sl * 2000) + pw + i * 1e-4);
  }
  // P2: protect stable big cards + runner points
  pushScored(2, (c, tr, es, pw, pt, mu, sl, i) => {
    let sc = sl * 800 + pw + i * 1e-4 + (tr ? 1e7 + pw * 2 : 0);
    if (mu >= 3) sc += 6e5;
    else if (mu === 2 && (tr || isA(c, tr) || isK(c, tr))) sc += 5e5;
    else if (mu === 2) sc += 2e5;
    if (isA(c, tr)) sc += 3e5;
    if (pt > 0 && sl >= 6 && mu >= 2) sc += 1.5e5;
    return sc;
  });
  pushScored(2, (c, tr, es, pw, pt, mu, sl, i) =>
    sl * 600 + pw + i * 1e-4 + (tr ? 1e7 : 0) + (mu >= 2 ? 4e5 * mu : 0) + (isA(c, tr) ? 4e5 : 0) - (pt > 0 && mu === 1 && sl <= 4 ? 8e4 : 0));
  // P3: strong trump point burying
  pushScored(3, (c, tr, es, pw, pt, mu, sl, i) =>
    sl * 700 + pw + i * 1e-4 + (tr ? 1e7 + pw : 0) + (isA(c, tr) ? 3e5 : 0) + (mu >= 2 ? 1.5e5 * mu : 0) - (!tr && pt > 0 && mu === 1 ? 1.2e5 + pt * 4000 : 0) - (es === s1 && !isA(c, tr) ? 6e4 : 0));
  pushScored(3, (c, tr, es, pw, pt, mu, sl, i) =>
    sl * 500 + pw + i * 1e-4 + (tr ? 1e7 + pw : 0) + (isA(c, tr) ? 2.5e5 : 0) - (!tr && pt > 0 ? (mu === 1 ? 1.8e5 : 4e4) + pt * 5000 : 0));
  // P4: weak trump safe bottom (0pt / <=10pt void)
  pushScored(4, (c, tr, es, pw, pt, mu, sl, i) =>
    (tr ? 1e7 + pw : 0) + (pt > 0 ? 5e6 + pt * 1000 : 0) + (isA(c, tr) ? 3e5 : 0) + (mu >= 2 ? 6e4 * mu : 0) + sl * 1500 + pw + i * 1e-4);
  pushScored(4, (c, tr, es, pw, pt, mu, sl, i) =>
    (tr ? 1e7 + pw : 0) + (pt >= 10 ? 5e6 : pt === 5 ? 8e4 : 0) + (isA(c, tr) ? 2.5e5 : 0) + (mu >= 2 ? 5e4 * mu : 0) + sl * 1500 + pw + i * 1e-4);
  pushScored(4, (c, tr, es, pw, pt, mu, sl, i) =>
    (tr ? 1e7 + pw : 0) + (pt > 0 ? 5e6 : 0) + (es === s1 ? -1e5 : sl * 2000) + (mu >= 2 ? 2e4 * mu : 0) + pw + i * 1e-4);
  pushScored(4, (c, tr, es, pw, pt, mu, sl, i) =>
    (tr ? 1e7 + pw : 0) + (pt > 0 ? 5e6 : 0) + (es === s2 && s2 >= 0 ? -1e5 : sl * 2000) + pw + i * 1e-4);
  // P5: secondary suit switches + 1-2 card tweaks
  if (s2 >= 0) {
    pushScored(5, (c, tr, es, pw, pt, mu, sl, i) => (tr ? 1e7 + pw : 0) + (es === s2 ? -1e5 : sl * 2000) + pw + i * 1e-4);
    pushScored(5, (c, tr, es, pw, pt, mu, sl, i) => (tr ? 1e7 + pw : 0) + (es === s2 ? (pt > 0 ? 4e5 : -1e5) : sl * 2000) + pw + i * 1e-4);
  }
  if (s3 >= 0) {
    pushScored(5, (c, tr, es, pw, pt, mu, sl, i) => (tr ? 1e7 + pw : 0) + (es === s3 ? -1e5 : sl * 2000) + (pt > 0 ? 4e5 : 0) + pw + i * 1e-4);
  }
  const inIdx = [], outIdx = [];
  for (let i = 0; i < n; i++) {
    if (baseMask[i]) inIdx.push(i);
    else if (!T[ids[i]]) outIdx.push(i);
  }
  outIdx.sort((a, b) => (PT[ids[a]] - PT[ids[b]]) || (sCnt[E[ids[a]]] - sCnt[E[ids[b]]]) || (P[ids[a]] - P[ids[b]]) || a - b);
  inIdx.sort((a, b) => (PT[ids[b]] - PT[ids[a]]) || (P[ids[b]] - P[ids[a]]) || a - b);
  for (let a = 0; a < inIdx.length && masks.length < maxCands; a++) {
    for (let b = 0; b < outIdx.length && masks.length < maxCands; b++) {
      tmpMask.set(baseMask); tmpMask[inIdx[a]] = 0; tmpMask[outIdx[b]] = 1;
      addMask(tmpMask, 5);
    }
  }
  for (let a = 0; a < inIdx.length && masks.length < maxCands && outIdx.length >= 2; a++) {
    for (let b = a + 1; b < inIdx.length && masks.length < maxCands; b++) {
      tmpMask.set(baseMask); tmpMask[inIdx[a]] = 0; tmpMask[inIdx[b]] = 0;
      tmpMask[outIdx[0]] = 1; tmpMask[outIdx[1]] = 1;
      addMask(tmpMask, 5);
    }
  }
  return { ids, sCnt, masks, counts, bottomPts, protos };
}
function sampleOpponents(pool, seed, oppHands) {
  const total = pool.length, rand = makeRng(seed);
  for (let i = total - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1)), v = pool[i];
    pool[i] = pool[j]; pool[j] = v;
  }
  oppHands[0].fill(0); oppHands[1].fill(0); oppHands[2].fill(0);
  const per = (total / 3) | 0;
  for (let i = 0; i < total; i++) oppHands[i < per ? 0 : i < per * 2 ? 1 : 2][pool[i]]++;
}
function rolloutFullDeal(decHand, oppHands, bottomCnt, meta, sc) {
  const { hands, lens, moves, buffer } = sc;
  hands[0].set(decHand); hands[1].set(oppHands[0]); hands[2].set(oppHands[1]); hands[3].set(oppHands[2]);
  lens[0] = 39; lens[1] = 39; lens[2] = 39; lens[3] = 39;
  let leader = 0, defPts = 0, lastLeader = 0, lastWinner = 0;
  while (lens[leader] > 0) {
    lastLeader = leader;
    for (let off = 0; off < 4; off++) {
      const s = (lastLeader + off) & 3;
      const code = pickFastRolloutMove(hands[s], moves, off, s, 0, lens[s], meta, buffer);
      if (!code) throw Error('No legal bottom rollout move');
      moves[off] = code; fk.applyMoveInPlace(hands[s], code); lens[s] -= fk.moveLen(code);
    }
    const res = fk.resolveTrickWinner(moves[0], moves[1], moves[2], moves[3], lastLeader, meta);
    lastWinner = res & 3;
    if ((lastWinner & 1) === 1) defPts += res >>> 2;
    leader = lastWinner;
  }
  const bonus = fk.computeBottomBonus(moves[(lastWinner - lastLeader) & 3], bottomCnt, (lastWinner & 1) === 1, meta);
  return { defPts: defPts + bonus, captured: bonus > 0 ? 1 : 0 };
}
function chooseDeepBottom(hand45, options = {}) {
  const cfg = { ...DEEP_BOTTOM_CONFIG, ...(options.config || {}) };
  const k = options.bottomCount || 6, trumpSuit = options.trumpSuit;
  const trumpRank = options.trumpRank !== undefined && options.trumpRank !== null ? options.trumpRank : options.currentLevel;
  const meta = options.meta || fk.createKernelMeta(trumpSuit, trumpRank);
  const baseCards = resolveBaseline(hand45, trumpSuit, trumpRank, k, options.baselineCards);
  const n = hand45.length, ids = new Int8Array(n), handCnt = new Uint8Array(54);
  for (let i = 0; i < n; i++) {
    const cid = fk.cardToId(hand45[i]);
    if (cid < 0) throw Error('Invalid card in hand45');
    ids[i] = cid; handCnt[cid]++;
  }
  const baseMask = mapBaselineMask(hand45, baseCards, ids, k);
  if (!baseMask) throw Error('Baseline cards do not match hand45');
  const gen = generateBottomCandidates(hand45, meta, baseMask, cfg, k), C = gen.masks.length;
  const rawPool = new Uint8Array(162);
  let total = 0;
  for (let id = 0; id < 54; id++) {
    const rem = 3 - handCnt[id];
    if (rem < 0) throw Error('Invalid hand45 multiplicity at id=' + id);
    for (let j = 0; j < rem; j++) rawPool[total++] = id;
  }
  const pool = rawPool.subarray(0, total);
  const oppHands = [new Uint8Array(54), new Uint8Array(54), new Uint8Array(54)];
  const decHands = gen.counts.map(bc => {
    const h = new Uint8Array(54);
    for (let id = 0; id < 54; id++) h[id] = handCnt[id] - bc[id];
    return h;
  });
  let fp = fnvMix(fnvMix(2166136261, meta.trumpSuitIdx), meta.levelIdx);
  for (let id = 0; id < 54; id++) fp = fnvMix(fp, handCnt[id]);
  const sc = { hands: [new Uint8Array(54), new Uint8Array(54), new Uint8Array(54), new Uint8Array(54)], lens: new Int16Array(4), moves: new Int32Array(4), buffer: new Int32Array(256) };
  const s1Def = new Float64Array(C), s1Cap = new Float64Array(C), s1Cost = new Float64Array(C);
  for (let w = 0; w < cfg.stage1Worlds; w++) {
    sampleOpponents(pool, fnvMix(fp, w + 1), oppHands);
    for (let c = 0; c < C; c++) {
      const r = rolloutFullDeal(decHands[c], oppHands, gen.counts[c], meta, sc);
      s1Def[c] += r.defPts; s1Cap[c] += r.captured;
    }
  }
  for (let c = 0; c < C; c++) {
    s1Cost[c] = (s1Def[c] / cfg.stage1Worlds) + cfg.bottomCaptureRiskWeight * (s1Cap[c] / cfg.stage1Worlds) * gen.bottomPts[c];
  }
  const ranked = Array.from({ length: C }, (_, i) => i).sort((a, b) => s1Cost[a] - s1Cost[b] || a - b);
  let chosenIdx = 0, earlyExit = false, stage2WorldsRun = 0, baselineCost = s1Cost[0], bestCost = s1Cost[0];
  const canExit = C <= 1 || ((s1Cost[ranked[1]] - s1Cost[ranked[0]] >= cfg.earlyExitGapPts) && (ranked[0] === 0 || s1Cost[0] - s1Cost[ranked[0]] >= cfg.earlyExitGapPts));
  if (canExit) {
    earlyExit = true;
    const best = ranked[0];
    if (best !== 0 && s1Cost[0] - s1Cost[best] >= cfg.minGainOverBaselinePts) { chosenIdx = best; bestCost = s1Cost[best]; }
  } else {
    const elites = [0];
    for (const idx of ranked) { if (elites.length >= cfg.eliteK) break; if (idx !== 0) elites.push(idx); }
    const E = elites.length, s2Def = new Float64Array(E), s2Cap = new Float64Array(E), s2Cost = new Float64Array(E);
    const maxThink = options.maxThinkMs ?? cfg.softBudgetMs, useClock = maxThink < 99999, t0 = useClock ? Date.now() : 0;
    for (let w = 0; w < cfg.stage2Worlds; w++) {
      sampleOpponents(pool, fnvMix(fp, 10000 + w), oppHands);
      for (let e = 0; e < E; e++) {
        const r = rolloutFullDeal(decHands[elites[e]], oppHands, gen.counts[elites[e]], meta, sc);
        s2Def[e] += r.defPts; s2Cap[e] += r.captured;
      }
      stage2WorldsRun++;
      if (useClock && stage2WorldsRun % 8 === 0 && stage2WorldsRun >= Math.min(cfg.minStage2Worlds, cfg.stage2Worlds) && Date.now() - t0 >= Math.min(cfg.softBudgetMs, maxThink)) break;
    }
    for (let e = 0; e < E; e++) {
      s2Cost[e] = (s2Def[e] / stage2WorldsRun) + cfg.bottomCaptureRiskWeight * (s2Cap[e] / stage2WorldsRun) * gen.bottomPts[elites[e]];
    }
    baselineCost = s2Cost[0];
    let bestE = 0;
    for (let e = 1; e < E; e++) if (s2Cost[e] < s2Cost[bestE] || (s2Cost[e] === s2Cost[bestE] && elites[e] < elites[bestE])) bestE = e;
    if (bestE !== 0 && baselineCost - s2Cost[bestE] >= cfg.minGainOverBaselinePts) { chosenIdx = elites[bestE]; bestCost = s2Cost[bestE]; }
    else { chosenIdx = 0; bestCost = baselineCost; }
  }
  const mask = gen.masks[chosenIdx], cards = [], cardIds = [];
  for (let i = 0; i < n; i++) if (mask[i]) { cards.push(hand45[i]); cardIds.push(hand45[i].id); }
  return {
    cards, cardIds,
    stats: {
      candCount: C, earlyExit, stage2WorldsRun, changedFromBaseline: chosenIdx !== 0,
      baselineCost, bestCost, chosenBottomPts: gen.bottomPts[chosenIdx],
      voidedSuitsCount: countVoidedSideSuits(gen.sCnt, gen.ids, mask, meta.effSuit)
    }
  };
}
module.exports = { DEEP_BOTTOM_CONFIG, generateBottomCandidates, chooseDeepBottom };
