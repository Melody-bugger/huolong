// Stage 121 Wave 1A: Zero-GC DouZero Q-value fusion advisor (mean-centered, clipped delta)
'use strict';

const fk = require('./fast-kernel');
const nnFeatures = require('./nn-features');
const nnMlp = require('./nn-mlp');
const deepFeatures = require('./nn-deep-features');
const deepNet = require('./nn-deep-net');
const DEEP_NN_ADVISOR_CONFIG = Object.freeze({ minHandCards: 4, maxHandCards: 39, nnWeight: 0.5, maxDeltaClip: 12.0, minSpreadThreshold: 0.05, leadScale: 0.75, followScale: 1.0, outputUnitScale: 100.0 });

const NN_ADVISOR_CONFIG = Object.freeze({
  minHandCards: 4,
  maxHandCards: 39,
  nnWeight: 0.35,
  maxDeltaClip: 10.0,
  minSpreadThreshold: 0.05,
  leadScale: 1.0,
  followScale: 1.0
});

const NN_ADVISOR_V2_CONFIG = Object.freeze({
  minHandCards: 4,
  maxHandCards: 39,
  nnWeight: 0.8,
  maxDeltaClip: 14.0,
  minSpreadThreshold: 0.05,
  leadScale: 1.0,
  followScale: 1.0,
  outputUnitScale: 20.0
});

const NN_ADVISOR_V3_CONFIG = Object.freeze({
  minHandCards: 4,
  maxHandCards: 39,
  nnWeight: 0.8,
  maxDeltaClip: 14.0,
  minSpreadThreshold: 0.05,
  leadScale: 0.5,
  followScale: 1.0,
  outputUnitScale: 20.0
});

function extractCards(item) {
  if (Array.isArray(item)) return item;
  if (item && Array.isArray(item.cards)) return item.cards;
  if (item && item.cand && Array.isArray(item.cand.cards)) return item.cand.cards;
  return null;
}

function scoreCandidatesRawQ(gs, mySeat, hand, candidates, belief, meta, opts) {
  if (!gs || !Array.isArray(hand) || !Array.isArray(candidates) || !candidates.length) return null;
  const m = meta || fk.createKernelMeta(gs.trumpSuit, gs.currentLevel != null ? gs.currentLevel : gs.trumpRank);
  if (opts && opts.useDeep === true) {
    const model = deepNet.loadDeepModel();
    if (!model) return null;
    const state = new Float32Array(deepFeatures.DEEP_STATE_DIM);
    const action = new Float32Array(deepFeatures.DEEP_ACTION_DIM);
    const scratch = deepNet.createDeepScratch();
    const ctx = deepFeatures.encodeDeepState(gs, mySeat, hand, belief, m, state);
    deepNet.precomputeDeepState(model, state, scratch);
    const out = new Float64Array(candidates.length);
    for (let i = 0; i < candidates.length; i++) {
      const cards = extractCards(candidates[i]);
      if (!cards || !cards.length) return null;
      deepFeatures.encodeDeepAction(cards, ctx, m, action);
      const q = deepNet.scoreDeepAction(model, scratch.sProj, action, scratch) * DEEP_NN_ADVISOR_CONFIG.outputUnitScale;
      if (!Number.isFinite(q)) return null;
      out[i] = q;
    }
    return out;
  }
  const useV3 = !!(opts && opts.useV3 === true);
  const useV2 = !useV3 && !!(opts && opts.useV2 === true);
  let model;
  if (useV3) {
    const cur = Array.isArray(gs.currentTrick) ? gs.currentTrick : (Array.isArray(gs.roundPlays) ? gs.roundPlays : []);
    const v3 = nnMlp.loadFrozenModelV3();
    model = cur.length === 0 ? v3.lead : v3.follow;
  } else {
    model = useV2 ? nnMlp.loadFrozenModelV2() : nnMlp.loadFrozenModel();
  }
  const outputScale = useV3 ? NN_ADVISOR_V3_CONFIG.outputUnitScale : (useV2 ? NN_ADVISOR_V2_CONFIG.outputUnitScale : 100.0);
  const stateVec = new Float32Array(nnFeatures.NN_STATE_DIM);
  const actionVec = new Float32Array(nnFeatures.NN_ACTION_DIM);
  const stateHidden = new Float32Array(nnMlp.H1_DIM);
  const h1 = new Float32Array(nnMlp.H1_DIM);
  const h2 = new Float32Array(nnMlp.H2_DIM);
  const ctx = nnFeatures.encodeStateFeatures(gs, mySeat, hand, belief, m, stateVec);
  nnMlp.precomputeStateHidden(model, stateVec, stateHidden);
  const rawQ = new Float64Array(candidates.length);
  for (let i = 0; i < candidates.length; i++) {
    const cards = extractCards(candidates[i]);
    if (!cards || !cards.length) return null;
    nnFeatures.encodeActionFeatures(cards, ctx, m, actionVec);
    const q = nnMlp.scoreActionWithCache(model, stateHidden, actionVec, h1, h2) * outputScale;
    if (!Number.isFinite(q)) return null;
    rawQ[i] = q;
  }
  return rawQ;
}

function computeNnAdvisorDeltas(gs, mySeat, hand, candidates, belief, meta, flags) {
  const useDeep = !!(flags && flags.deepNnAdvisor);
  const useV3 = !!(flags && flags.nnAdvisorV3);
  const useV2 = !useV3 && !!(flags && flags.nnAdvisorV2);
  const C = useDeep ? DEEP_NN_ADVISOR_CONFIG : useV3 ? NN_ADVISOR_V3_CONFIG : (useV2 ? NN_ADVISOR_V2_CONFIG : NN_ADVISOR_CONFIG);
  if (!flags || !flags.tactics || !(flags.nnAdvisor || useV2 || useV3 || useDeep)) return null;
  if (!gs || !Array.isArray(hand) || !Array.isArray(candidates) || candidates.length < 2) return null;
  if (hand.length < C.minHandCards || hand.length > C.maxHandCards) return null;
  try {
    const rawQ = scoreCandidatesRawQ(gs, mySeat, hand, candidates, belief, meta, useDeep ? { useDeep: true } : useV3 ? { useV3: true } : (useV2 ? { useV2: true } : undefined));
    if (!rawQ) return null;
    const n = rawQ.length;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += rawQ[i];
    const meanQ = sum / n;
    let sq = 0;
    for (let i = 0; i < n; i++) { const d = rawQ[i] - meanQ; sq += d * d; }
    const stdQ = Math.sqrt(sq / n);
    if (!Number.isFinite(stdQ) || stdQ < C.minSpreadThreshold) return null;

    const cur = Array.isArray(gs.currentTrick) ? gs.currentTrick
      : (Array.isArray(gs.roundPlays) ? gs.roundPlays : []);
    const phaseScale = cur.length === 0 ? C.leadScale : C.followScale;
    const mult = C.nnWeight * phaseScale;
    const clip = C.maxDeltaClip;
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let d = (rawQ[i] - meanQ) * mult;
      if (!Number.isFinite(d)) return null;
      if (d > clip) d = clip;
      else if (d < -clip) d = -clip;
      out[i] = d;
    }
    return out;
  } catch (_err) {
    return null;
  }
}

module.exports = {
  DEEP_NN_ADVISOR_CONFIG,
  NN_ADVISOR_CONFIG,
  NN_ADVISOR_V2_CONFIG,
  NN_ADVISOR_V3_CONFIG,
  scoreCandidatesRawQ,
  computeNnAdvisorDeltas
};
