'use strict';
const path = require('path');
const fk = require('./fast-kernel');
const deepFeat = require('./nn-deep-features');
const deepNet = require('./nn-deep-net');

const PRIOR_S129_BIN_PATH = path.join(__dirname, 'nn-prior-s129.bin');

const DEEP_PRIOR_S129_CONFIG = Object.freeze({
  minHandCards: 4,
  maxHandCards: 39,
  nnWeight: 1.00,
  leadScale: 1.25,
  followScale: 0.95,
  maxDeltaClip: 26.0,
  minSpreadThreshold: 0.05,
  blendV2FollowWeight: 0.0,
  outputUnitScale: 100.0,
  screenPriorTopK: 2,
  protectPriorTop1: true
});

function cardsOf(c) {
  return Array.isArray(c) ? c : (c && (c.cards || (c.cand && c.cand.cards)));
}

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function scoreDeepPriorRawQ(gs, mySeat, hand, candidates, belief, meta, config = DEEP_PRIOR_S129_CONFIG) {
  const n = Array.isArray(candidates) ? candidates.length : 0;
  const out = new Float64Array(n);
  if (n === 0 || !Array.isArray(hand)) return out;
  if (hand.length < config.minHandCards || hand.length > config.maxHandCards) return out;
  const model = deepNet.loadDeepModel(config.binPath || PRIOR_S129_BIN_PATH);
  if (!model) return out;
  const m = meta || fk.createKernelMeta(gs.trumpSuit, gs.currentLevel ?? gs.trumpRank);
  const stateVec = new Float32Array(224);
  const actionVec = new Float32Array(96);
  const scratch = deepNet.createDeepScratch();
  const ctx = deepFeat.encodeDeepState(gs, mySeat, hand, belief, m, stateVec);
  const sProj = deepNet.precomputeDeepState(model, stateVec, scratch);
  const scale = Number.isFinite(config.outputUnitScale) ? config.outputUnitScale : DEEP_PRIOR_S129_CONFIG.outputUnitScale;
  for (let i = 0; i < n; i++) {
    const code = fk.cardsToMoveCode(cardsOf(candidates[i]));
    if (!code) {
      out[i] = 0;
      continue;
    }
    deepFeat.encodeDeepActionCode(code, ctx, m, actionVec);
    const q = deepNet.scoreDeepAction(model, sProj, actionVec, scratch);
    out[i] = Number.isFinite(q) ? q * scale : 0;
  }
  return out;
}

function evaluateDeepPriorS129(gs, mySeat, hand, candidates, belief, meta, config = DEEP_PRIOR_S129_CONFIG) {
  const cfg = config === DEEP_PRIOR_S129_CONFIG ? config : { ...DEEP_PRIOR_S129_CONFIG, ...config };
  const n = Array.isArray(candidates) ? candidates.length : 0;
  const deltas = new Float64Array(n);
  const rawPriorScores = new Float64Array(n);
  const result = { deltas, rawPriorScores };
  if (n <= 1 || !Array.isArray(hand)) return result;
  if (hand.length < cfg.minHandCards || hand.length > cfg.maxHandCards) return result;
  const raw = scoreDeepPriorRawQ(gs, mySeat, hand, candidates, belief, meta, cfg);
  let mean = 0;
  let minV = raw[0];
  let maxV = raw[0];
  for (let i = 0; i < n; i++) {
    mean += raw[i];
    if (raw[i] < minV) minV = raw[i];
    if (raw[i] > maxV) maxV = raw[i];
  }
  mean /= n;
  for (let i = 0; i < n; i++) rawPriorScores[i] = raw[i] - mean;
  const spread = maxV - minV;
  if (!(spread >= cfg.minSpreadThreshold)) return result;
  const cur = Array.isArray(gs.currentTrick)
    ? gs.currentTrick
    : ((gs.currentTrick && gs.currentTrick.plays) || gs.roundPlays || []);
  const isLead = cur.length === 0;
  const mult = cfg.nnWeight * (isLead ? cfg.leadScale : cfg.followScale);
  let postMean = 0;
  for (let i = 0; i < n; i++) {
    const v = clamp((raw[i] - mean) * mult, -cfg.maxDeltaClip, cfg.maxDeltaClip);
    deltas[i] = Number.isFinite(v) ? v : 0;
    postMean += deltas[i];
  }
  postMean /= n;
  for (let i = 0; i < n; i++) deltas[i] -= postMean;
  return result;
}

function scoreDeepPriorS129(...args) {
  return evaluateDeepPriorS129(...args).deltas;
}

module.exports = {
  PRIOR_S129_BIN_PATH,
  DEEP_PRIOR_S129_CONFIG,
  scoreDeepPriorRawQ,
  evaluateDeepPriorS129,
  scoreDeepPriorS129
};
