// Tensor order: s0,r1a,r1b,r2a,r2b,sp,a0,f1,out; each LN layer has W,b,gamma,beta.
'use strict';
const fs = require('fs'), path = require('path');
const SHAPES = Object.freeze([[256, 224], [256, 256], [256, 256], [256, 256], [256, 256], [128, 256], [128, 96], [128, 256], [1, 128]].map(Object.freeze));
const cache = new Map();
function loadDeepModel(binPath = path.join(__dirname, 'nn-deep-v1.bin')) {
  const key = path.resolve(binPath); if (cache.has(key)) return cache.get(key);
  try {
    const size = fs.statSync(key).size; if (size > 1048576 || size < 12) return null;
    const b = fs.readFileSync(key); let off = 12;
    if (b.toString('ascii', 0, 4) !== 'HLDN' || b.readUInt32LE(4) !== 1 || b.readUInt32LE(8) !== 34) return null;
    function tensor(rows, cols, matrix) {
      if (off + 12 > b.length) throw Error('short tensor');
      const r = b.readUInt32LE(off), c = b.readUInt32LE(off + 4), scale = b.readFloatLE(off + 8); off += 12;
      if (r !== rows || c !== cols || !Number.isFinite(scale) || (matrix ? scale <= 0 : scale !== 0)) throw Error('tensor schema');
      const n = rows * cols, width = scale ? 2 : 4;
      if (off + n * width > b.length) throw Error('short data');
      const v = new Float32Array(n);
      for (let i = 0; i < n; i++) { v[i] = scale ? b.readInt16LE(off + i * 2) * scale : b.readFloatLE(off + i * 4); if (!Number.isFinite(v[i])) throw Error('nonfinite'); }
      off += n * width; return v;
    }
    const layers = SHAPES.map(([rows, cols], i) => {
      const layer = { rows, cols, w: tensor(rows, cols, true), b: tensor(1, rows, false) };
      if (i < 8) { layer.g = tensor(1, rows, false); layer.t = tensor(1, rows, false); }
      return Object.freeze(layer);
    });
    if (off !== b.length) return null;
    const model = Object.freeze({ layers: Object.freeze(layers), bytes: b.length }); cache.set(key, model); return model;
  } catch (_e) { return null; }
}
function createDeepScratch() {
  return { h0: new Float32Array(256), r: new Float32Array(256), h1: new Float32Array(256),
    h2: new Float32Array(256), sProj: new Float32Array(128), aProj: new Float32Array(128),
    fused: new Float32Array(256), f1: new Float32Array(128) };
}
function linearLN(layer, x, y, residual) {
  const { w, b, rows, cols, g, t } = layer; let mean = 0;
  for (let r = 0; r < rows; r++) {
    let v = b[r], base = r * cols;
    for (let j = 0; j < cols; j++) v += w[base + j] * x[j];
    y[r] = v; mean += y[r];
  }
  mean /= rows; let variance = 0;
  for (let r = 0; r < rows; r++) variance += (y[r] - mean) * (y[r] - mean);
  const inv = 1 / Math.sqrt(variance / rows + 1e-5);
  for (let r = 0; r < rows; r++) {
    const v = (y[r] - mean) * inv * g[r] + t[r] + (residual ? residual[r] : 0);
    y[r] = v > 0 ? v : 0.05 * v;
  }
}
function precomputeDeepState(model, state, scratch) {
  const l = model.layers, s = scratch;
  linearLN(l[0], state, s.h0); linearLN(l[1], s.h0, s.r); linearLN(l[2], s.r, s.h1, s.h0);
  linearLN(l[3], s.h1, s.r); linearLN(l[4], s.r, s.h2, s.h1); linearLN(l[5], s.h2, s.sProj);
  return s.sProj;
}
function scoreDeepAction(model, sProj, action, scratch) {
  const s = scratch, l = model.layers;
  linearLN(l[6], action, s.aProj);
  for (let j = 0; j < 128; j++) { s.fused[j] = sProj[j] + s.aProj[j]; s.fused[128 + j] = sProj[j] * s.aProj[j]; }
  linearLN(l[7], s.fused, s.f1); let q = l[8].b[0];
  for (let j = 0; j < 128; j++) q += l[8].w[j] * s.f1[j];
  return q;
}
module.exports = { loadDeepModel, createDeepScratch, precomputeDeepState, scoreDeepAction };
