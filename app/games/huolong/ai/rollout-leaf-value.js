// Stage 119 Wave 1A: 18-dim zero-GC rollout-horizon leaf value model (ridge regression)
'use strict';

const LEAF_VALUE_CONFIG = Object.freeze({
  featureCount: 18,
  ridgeLambda: 100.0,
  leafOutputScale: 2.1852,
  trainSeeds: Object.freeze([20260101, 20260102, 20260103, 20260104]),
  valSeeds: Object.freeze([20260105]),
  trainSamples: 8547,
  valSamples: 2141,
  valRmseBaseline: 19.2547,
  valRmseLearned: 18.8749,
  valR2: 0.8372
});

const LEAF_WEIGHTS = Object.freeze([
  -0.596077, 0.507107, 0, -0.382002, 1.460035, 1.865975, 0.095249, 0.30105, 1.579735,
  1.511966, 0.13993, 0.468167, -0.149258, 3.684447, 0, 0, 0, 0.226671
]);

function extractLeafFeatures(simHands, worldBottom, nextLeadSeat, remCards, declarerSide, meta, outFeat) {
  const { isTrump, effSuit, power } = meta;
  const pts = meta.points || meta.cardPoints;
  const defSide = declarerSide ^ 1;
  const h0 = simHands[0], h1 = simHands[1], h2 = simHands[2], h3 = simHands[3];
  const s0D = (0 === defSide) ? 1 : 0;
  const s1D = (1 === defSide) ? 1 : 0;

  let botPts = 0, remDeckPts = 0, defHeldPts = 0, decHeldPts = 0;
  let defMaster = 0, decMaster = 0, defTrump = 0, decTrump = 0;
  let defTrumpMulti = 0, decTrumpMulti = 0, defSideMulti = 0, decSideMulti = 0;
  let b0P = -1, b0Df = 0, b0Dc = 0, b1P = -1, b1Df = 0, b1Dc = 0;
  let b2P = -1, b2Df = 0, b2Dc = 0, b3P = -1, b3Df = 0, b3Dc = 0;
  let t0 = 0, t1 = 0, t2 = 0, t3 = 0, m0 = 0, m1 = 0, m2 = 0, m3 = 0;

  for (let id = 0; id < 54; id++) {
    const p = pts[id];
    if (worldBottom && worldBottom[id]) botPts += p * worldBottom[id];
    const c0 = h0[id], c1 = h1[id], c2 = h2[id], c3 = h3[id];
    const tot = c0 + c1 + c2 + c3;
    if (!tot) continue;
    const tr = isTrump[id], pw = power[id], es = effSuit[id];
    const cDef = s0D ? (c0 + c2) : (c1 + c3);
    const cDec = s0D ? (c1 + c3) : (c0 + c2);
    if (p) {
      remDeckPts += p * tot;
      defHeldPts += p * cDef;
      decHeldPts += p * cDec;
    }
    if (tr) {
      t0 += c0; t1 += c1; t2 += c2; t3 += c3;
      defTrump += cDef;
      decTrump += cDec;
      if (pw >= 7000) { defMaster += cDef; decMaster += cDec; }
      if (c0 >= 2) { if (s0D) defTrumpMulti += c0 - 1; else decTrumpMulti += c0 - 1; }
      if (c1 >= 2) { if (s1D) defTrumpMulti += c1 - 1; else decTrumpMulti += c1 - 1; }
      if (c2 >= 2) { if (s0D) defTrumpMulti += c2 - 1; else decTrumpMulti += c2 - 1; }
      if (c3 >= 2) { if (s1D) defTrumpMulti += c3 - 1; else decTrumpMulti += c3 - 1; }
    } else {
      const bit = 1 << es;
      if (c0) m0 |= bit; if (c1) m1 |= bit; if (c2) m2 |= bit; if (c3) m3 |= bit;
      if (c0 >= 2) { if (s0D) defSideMulti += c0 - 1; else decSideMulti += c0 - 1; }
      if (c1 >= 2) { if (s1D) defSideMulti += c1 - 1; else decSideMulti += c1 - 1; }
      if (c2 >= 2) { if (s0D) defSideMulti += c2 - 1; else decSideMulti += c2 - 1; }
      if (c3 >= 2) { if (s1D) defSideMulti += c3 - 1; else decSideMulti += c3 - 1; }
      if (es === 0) { if (pw > b0P) { b0P = pw; b0Df = cDef; b0Dc = cDec; } }
      else if (es === 1) { if (pw > b1P) { b1P = pw; b1Df = cDef; b1Dc = cDec; } }
      else if (es === 2) { if (pw > b2P) { b2P = pw; b2Df = cDef; b2Dc = cDec; } }
      else if (es === 3) { if (pw > b3P) { b3P = pw; b3Df = cDef; b3Dc = cDec; } }
    }
  }

  let defVoids = 0, decVoids = 0;
  if (t0 > 0) { const v = 4 - ((m0 & 1) + ((m0 >> 1) & 1) + ((m0 >> 2) & 1) + ((m0 >> 3) & 1)); if (s0D) defVoids += v; else decVoids += v; }
  if (t1 > 0) { const v = 4 - ((m1 & 1) + ((m1 >> 1) & 1) + ((m1 >> 2) & 1) + ((m1 >> 3) & 1)); if (s1D) defVoids += v; else decVoids += v; }
  if (t2 > 0) { const v = 4 - ((m2 & 1) + ((m2 >> 1) & 1) + ((m2 >> 2) & 1) + ((m2 >> 3) & 1)); if (s0D) defVoids += v; else decVoids += v; }
  if (t3 > 0) { const v = 4 - ((m3 & 1) + ((m3 >> 1) & 1) + ((m3 >> 2) & 1) + ((m3 >> 3) & 1)); if (s1D) defVoids += v; else decVoids += v; }

  const defSideBoss = b0Df + b1Df + b2Df + b3Df;
  const decSideBoss = b0Dc + b1Dc + b2Dc + b3Dc;
  const phase = remCards / 39.0;
  const leadSign = ((nextLeadSeat & 1) === defSide) ? 1.0 : -1.0;
  const f4 = defMaster - decMaster;
  const f5 = defTrump - decTrump;
  const f7 = defSideBoss - decSideBoss;

  outFeat[0] = 1.0; outFeat[1] = remDeckPts; outFeat[2] = botPts; outFeat[3] = leadSign;
  outFeat[4] = f4; outFeat[5] = f5; outFeat[6] = defTrumpMulti - decTrumpMulti;
  outFeat[7] = f7; outFeat[8] = defSideMulti - decSideMulti; outFeat[9] = defVoids - decVoids;
  outFeat[10] = defHeldPts - decHeldPts; outFeat[11] = f4 * phase; outFeat[12] = f5 * phase;
  outFeat[13] = f7 * phase; outFeat[14] = botPts * f4 * 0.1; outFeat[15] = botPts * f5 * 0.05;
  outFeat[16] = botPts * leadSign * 0.1; outFeat[17] = leadSign * (1.0 - phase);
  return remDeckPts + botPts;
}

function predictFutureDefPts(simHands, worldBottom, nextLeadSeat, remCards, declarerSide, meta) {
  const { isTrump, effSuit, power } = meta;
  const pts = meta.points || meta.cardPoints;
  const defSide = declarerSide ^ 1;
  const h0 = simHands[0], h1 = simHands[1], h2 = simHands[2], h3 = simHands[3];
  const s0D = (0 === defSide) ? 1 : 0;
  const s1D = (1 === defSide) ? 1 : 0;

  let botPts = 0, remDeckPts = 0, defHeldPts = 0, decHeldPts = 0;
  let defMaster = 0, decMaster = 0, defTrump = 0, decTrump = 0;
  let defTrumpMulti = 0, decTrumpMulti = 0, defSideMulti = 0, decSideMulti = 0;
  let b0P = -1, b0Df = 0, b0Dc = 0, b1P = -1, b1Df = 0, b1Dc = 0;
  let b2P = -1, b2Df = 0, b2Dc = 0, b3P = -1, b3Df = 0, b3Dc = 0;
  let t0 = 0, t1 = 0, t2 = 0, t3 = 0, m0 = 0, m1 = 0, m2 = 0, m3 = 0;

  for (let id = 0; id < 54; id++) {
    const p = pts[id];
    if (worldBottom && worldBottom[id]) botPts += p * worldBottom[id];
    const c0 = h0[id], c1 = h1[id], c2 = h2[id], c3 = h3[id];
    const tot = c0 + c1 + c2 + c3;
    if (!tot) continue;
    const tr = isTrump[id], pw = power[id], es = effSuit[id];
    const cDef = s0D ? (c0 + c2) : (c1 + c3);
    const cDec = s0D ? (c1 + c3) : (c0 + c2);
    if (p) { remDeckPts += p * tot; defHeldPts += p * cDef; decHeldPts += p * cDec; }
    if (tr) {
      t0 += c0; t1 += c1; t2 += c2; t3 += c3;
      defTrump += cDef; decTrump += cDec;
      if (pw >= 7000) { defMaster += cDef; decMaster += cDec; }
      if (c0 >= 2) { if (s0D) defTrumpMulti += c0 - 1; else decTrumpMulti += c0 - 1; }
      if (c1 >= 2) { if (s1D) defTrumpMulti += c1 - 1; else decTrumpMulti += c1 - 1; }
      if (c2 >= 2) { if (s0D) defTrumpMulti += c2 - 1; else decTrumpMulti += c2 - 1; }
      if (c3 >= 2) { if (s1D) defTrumpMulti += c3 - 1; else decTrumpMulti += c3 - 1; }
    } else {
      const bit = 1 << es;
      if (c0) m0 |= bit; if (c1) m1 |= bit; if (c2) m2 |= bit; if (c3) m3 |= bit;
      if (c0 >= 2) { if (s0D) defSideMulti += c0 - 1; else decSideMulti += c0 - 1; }
      if (c1 >= 2) { if (s1D) defSideMulti += c1 - 1; else decSideMulti += c1 - 1; }
      if (c2 >= 2) { if (s0D) defSideMulti += c2 - 1; else decSideMulti += c2 - 1; }
      if (c3 >= 2) { if (s1D) defSideMulti += c3 - 1; else decSideMulti += c3 - 1; }
      if (es === 0) { if (pw > b0P) { b0P = pw; b0Df = cDef; b0Dc = cDec; } }
      else if (es === 1) { if (pw > b1P) { b1P = pw; b1Df = cDef; b1Dc = cDec; } }
      else if (es === 2) { if (pw > b2P) { b2P = pw; b2Df = cDef; b2Dc = cDec; } }
      else if (es === 3) { if (pw > b3P) { b3P = pw; b3Df = cDef; b3Dc = cDec; } }
    }
  }

  let defVoids = 0, decVoids = 0;
  if (t0 > 0) { const v = 4 - ((m0 & 1) + ((m0 >> 1) & 1) + ((m0 >> 2) & 1) + ((m0 >> 3) & 1)); if (s0D) defVoids += v; else decVoids += v; }
  if (t1 > 0) { const v = 4 - ((m1 & 1) + ((m1 >> 1) & 1) + ((m1 >> 2) & 1) + ((m1 >> 3) & 1)); if (s1D) defVoids += v; else decVoids += v; }
  if (t2 > 0) { const v = 4 - ((m2 & 1) + ((m2 >> 1) & 1) + ((m2 >> 2) & 1) + ((m2 >> 3) & 1)); if (s0D) defVoids += v; else decVoids += v; }
  if (t3 > 0) { const v = 4 - ((m3 & 1) + ((m3 >> 1) & 1) + ((m3 >> 2) & 1) + ((m3 >> 3) & 1)); if (s1D) defVoids += v; else decVoids += v; }

  const phase = remCards / 39.0;
  const f3 = ((nextLeadSeat & 1) === defSide) ? 1.0 : -1.0;
  const f4 = defMaster - decMaster;
  const f5 = defTrump - decTrump;
  const f7 = (b0Df + b1Df + b2Df + b3Df) - (b0Dc + b1Dc + b2Dc + b3Dc);
  const w = LEAF_WEIGHTS;
  const pred = w[0]
    + w[1] * remDeckPts + w[2] * botPts + w[3] * f3
    + w[4] * f4 + w[5] * f5 + w[6] * (defTrumpMulti - decTrumpMulti)
    + w[7] * f7 + w[8] * (defSideMulti - decSideMulti)
    + w[9] * (defVoids - decVoids) + w[10] * (defHeldPts - decHeldPts)
    + w[11] * (f4 * phase) + w[12] * (f5 * phase) + w[13] * (f7 * phase)
    + w[14] * (botPts * f4 * 0.1) + w[15] * (botPts * f5 * 0.05)
    + w[16] * (botPts * f3 * 0.1) + w[17] * (f3 * (1.0 - phase));
  const cap = remDeckPts + botPts;
  return pred < 0 ? 0 : (pred > cap ? cap : pred);
}

function solveRidge(xtx, xty, n, lambda) {
  const A = new Float64Array(n * n);
  const b = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    b[i] = xty[i];
    for (let j = 0; j < n; j++) A[i * n + j] = xtx[i * n + j] + (i === j && i > 0 ? lambda : 0);
  }
  for (let col = 0; col < n; col++) {
    let piv = col, maxAbs = Math.abs(A[col * n + col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(A[r * n + col]);
      if (v > maxAbs) { maxAbs = v; piv = r; }
    }
    if (piv !== col) {
      for (let j = col; j < n; j++) {
        const tmp = A[col * n + j]; A[col * n + j] = A[piv * n + j]; A[piv * n + j] = tmp;
      }
      const tb = b[col]; b[col] = b[piv]; b[piv] = tb;
    }
    const diag = A[col * n + col];
    if (Math.abs(diag) < 1e-12) continue;
    for (let r = col + 1; r < n; r++) {
      const f = A[r * n + col] / diag;
      if (!f) continue;
      for (let j = col; j < n; j++) A[r * n + j] -= f * A[col * n + j];
      b[r] -= f * b[col];
    }
  }
  const w = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let j = i + 1; j < n; j++) s -= A[i * n + j] * w[j];
    const d = A[i * n + i];
    w[i] = Math.abs(d) > 1e-12 ? (s / d) : 0;
  }
  return Array.from(w);
}

module.exports = {
  LEAF_VALUE_CONFIG,
  LEAF_WEIGHTS,
  extractLeafFeatures,
  predictFutureDefPts,
  solveRidge
};
