'use strict';
const fs = require('fs');
const path = require('path');
const fk = require('./fast-kernel');

const DEEP_LEAF_CONFIG = Object.freeze({
  minLeafCards: 1,
  leafValueWeight: 0.35,
  leafClampPts: 140.0,
  leafMidTricksOverride: 0,
  outputUnitScale: 100.0
});

const DIMS = Object.freeze([112, 96, 48, 1]);
const LEAKY = 0.05;
const modelCache = new Map();

function extractLeafFeatures(snap, out) {
  const m = snap.meta || fk.createKernelMeta(snap.trumpSuit, snap.trumpRank);
  const hands = snap.hands;
  const bottom = snap.bottom;
  const decSeat = snap.declarerSeat & 3;
  const leaderRel = ((snap.leaderSeat & 3) - decSeat) & 3;
  const cardsLeft = snap.cardsLeft;
  const curDefPts = snap.curDefPts;
  const pts = m.points;
  const power = m.power;
  const buckets = m.bucketIds;

  out.fill(0);

  let bottomPts = 0;
  if (bottom) {
    for (let id = 0; id < 54; id++) {
      const n = bottom[id];
      if (n) bottomPts += n * pts[id];
    }
  }

  let remPtsInHands = 0;
  let decSideTrumps = 0;
  let defSideTrumps = 0;
  let decSideBigTrumps = 0;
  let defSideBigTrumps = 0;
  let decSidePts = 0;
  let defSidePts = 0;

  for (let k = 0; k < 4; k++) {
    const s = (decSeat + k) & 3;
    const h = hands[s];
    const isDecSide = (k & 1) === 0;
    const base = 16 + k * 24;
    let seatPts = 0;
    let seatBig = 0;
    let seatTrumpPairs = 0;
    let seatVoidSide = 0;

    for (let su = 0; su < 5; su++) {
      const ids = buckets[su];
      let cnt = 0;
      let pairs = 0;
      let triples = 0;
      let highs = 0;
      const highCut = su === 4 ? 5500 : 10;
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        const n = h[id];
        if (!n) continue;
        cnt += n;
        if (n >= 2) pairs++;
        if (n >= 3) triples++;
        const pw = power[id];
        if (pw >= highCut) highs += n;
        const cp = pts[id];
        if (cp) seatPts += n * cp;
        if (su === 4 && pw >= 7000) seatBig += n;
      }
      const off = base + su * 4;
      out[off] = cnt / 15;
      out[off + 1] = pairs / 5;
      out[off + 2] = triples / 3;
      out[off + 3] = highs / 6;
      if (su === 4) {
        seatTrumpPairs = pairs;
        if (isDecSide) {
          decSideTrumps += cnt;
          decSideBigTrumps += seatBig;
        } else {
          defSideTrumps += cnt;
          defSideBigTrumps += seatBig;
        }
      } else if (cnt === 0) {
        seatVoidSide++;
      }
    }

    remPtsInHands += seatPts;
    if (isDecSide) decSidePts += seatPts;
    else defSidePts += seatPts;

    out[base + 20] = seatPts / 100;
    out[base + 21] = seatBig / 10;
    out[base + 22] = seatTrumpPairs / 4;
    out[base + 23] = seatVoidSide / 4;
  }

  out[0] = cardsLeft / 39;
  out[1] = curDefPts / 300;
  out[2] = remPtsInHands / 300;
  out[3] = bottomPts / 60;
  out[4 + leaderRel] = 1;
  out[8] = (leaderRel === 0 || leaderRel === 2) ? 1 : -1;
  out[9] = decSideTrumps / 48;
  out[10] = defSideTrumps / 48;
  out[11] = (defSideTrumps - decSideTrumps) / 24;
  out[12] = decSideBigTrumps / 12;
  out[13] = defSideBigTrumps / 12;
  out[14] = (defSidePts - decSidePts) / 100;
  out[15] = cardsLeft <= 8 ? 1 : 0;
  return out;
}

function loadLeafModel(binPath = path.join(__dirname, 'nn-leaf-v1.bin')) {
  const key = path.resolve(binPath);
  if (modelCache.has(key)) return modelCache.get(key);
  try {
    const stat = fs.statSync(key);
    if (stat.size < 24 || stat.size > 65536) return null;
    const buf = fs.readFileSync(key);
    if (buf.toString('ascii', 0, 4) !== 'HLLV') return null;
    if (buf.readUInt32LE(4) !== 1) return null;
    for (let i = 0; i < 4; i++) {
      if (buf.readUInt32LE(8 + i * 4) !== DIMS[i]) return null;
    }
    let off = 24;
    const layers = [];
    for (let l = 0; l < 3; l++) {
      const cols = DIMS[l];
      const rows = DIMS[l + 1];
      const nW = rows * cols;
      const wBytes = nW * 2;
      const bBytes = rows * 4;
      if (off + wBytes + 4 + bBytes > buf.length) return null;
      const w = new Float32Array(nW);
      const scaleOff = off + wBytes;
      const scale = buf.readFloatLE(scaleOff);
      if (!Number.isFinite(scale) || scale <= 0) return null;
      for (let i = 0; i < nW; i++) {
        w[i] = buf.readInt16LE(off + i * 2) * scale;
      }
      off = scaleOff + 4;
      const b = new Float32Array(rows);
      for (let i = 0; i < rows; i++) {
        const bv = buf.readFloatLE(off + i * 4);
        if (!Number.isFinite(bv)) return null;
        b[i] = bv;
      }
      off += bBytes;
      layers.push(Object.freeze({ rows, cols, w, b }));
    }
    if (off !== buf.length) return null;
    const model = Object.freeze({ layers: Object.freeze(layers), bytes: buf.length });
    modelCache.set(key, model);
    return model;
  } catch (_e) {
    return null;
  }
}

function createLeafScratch() {
  return {
    feat: new Float32Array(112),
    h0: new Float32Array(96),
    h1: new Float32Array(48)
  };
}

function evaluateLeafState(model, feat, scratch) {
  const l0 = model.layers[0];
  const l1 = model.layers[1];
  const l2 = model.layers[2];
  const h0 = scratch.h0;
  const h1 = scratch.h1;
  const w0 = l0.w;
  const b0 = l0.b;
  for (let r = 0; r < 96; r++) {
    let v = b0[r];
    const base = r * 112;
    for (let j = 0; j < 112; j++) v += w0[base + j] * feat[j];
    h0[r] = v > 0 ? v : LEAKY * v;
  }
  const w1 = l1.w;
  const b1 = l1.b;
  for (let r = 0; r < 48; r++) {
    let v = b1[r];
    const base = r * 96;
    for (let j = 0; j < 96; j++) v += w1[base + j] * h0[j];
    h1[r] = v > 0 ? v : LEAKY * v;
  }
  const w2 = l2.w;
  let out = l2.b[0];
  for (let j = 0; j < 48; j++) out += w2[j] * h1[j];
  return out;
}

function createLeafEvaluator(options = {}) {
  const model = options.model || loadLeafModel(options.binPath);
  if (!model) return null;
  const weight = Number.isFinite(options.leafValueWeight) ? options.leafValueWeight : DEEP_LEAF_CONFIG.leafValueWeight;
  const clampPts = Number.isFinite(options.leafClampPts) ? options.leafClampPts : DEEP_LEAF_CONFIG.leafClampPts;
  const unitScale = Number.isFinite(options.outputUnitScale) ? options.outputUnitScale : DEEP_LEAF_CONFIG.outputUnitScale;
  const scratch = createLeafScratch();
  return function evaluateLeaf(snap) {
    if (!snap || !(snap.cardsLeft >= DEEP_LEAF_CONFIG.minLeafCards)) return 0;
    extractLeafFeatures(snap, scratch.feat);
    const rawPts = evaluateLeafState(model, scratch.feat, scratch) * unitScale;
    const clamped = rawPts > clampPts ? clampPts : (rawPts < -clampPts ? -clampPts : rawPts);
    return clamped * weight;
  };
}

module.exports = {
  DEEP_LEAF_CONFIG,
  extractLeafFeatures,
  loadLeafModel,
  createLeafScratch,
  evaluateLeafState,
  createLeafEvaluator
};
