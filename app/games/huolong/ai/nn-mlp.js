// Stage 120 Wave 1B: 196->64->32->1 zero-GC MLP with first-layer state cache & Int16 Base64 quantization
'use strict';

const fs = require('fs');
const path = require('path');

const INPUT_DIM = 196;
const STATE_DIM = 136;
const ACTION_DIM = 60;
const H1_DIM = 64;
const H2_DIM = 32;
const OUT_DIM = 1;
const WEIGHTS_PATH = path.join(__dirname, 'nn-weights-v1.json');

let frozenModelCache = null;
let frozenModelV2Cache = null;
let frozenModelV3Cache = null;

function precomputeStateHidden(model, stateVec, stateHiddenOut) {
  const W1 = model.W1;
  const b1 = model.b1;
  for (let j = 0; j < H1_DIM; j++) {
    let s = b1[j];
    const row = j * INPUT_DIM;
    for (let i = 0; i < STATE_DIM; i++) s += W1[row + i] * stateVec[i];
    stateHiddenOut[j] = s;
  }
}

function scoreActionWithCache(model, stateHidden, actionVec, h1Buf, h2Buf) {
  const W1 = model.W1;
  const W2 = model.W2;
  const b2 = model.b2;
  const W3 = model.W3;
  const b3 = model.b3;
  for (let j = 0; j < H1_DIM; j++) {
    let s = stateHidden[j];
    const base = j * INPUT_DIM + STATE_DIM;
    for (let i = 0; i < ACTION_DIM; i++) s += W1[base + i] * actionVec[i];
    h1Buf[j] = s > 0 ? s : 0.05 * s;
  }
  for (let k = 0; k < H2_DIM; k++) {
    let s = b2[k];
    const row = k * H1_DIM;
    for (let j = 0; j < H1_DIM; j++) s += W2[row + j] * h1Buf[j];
    h2Buf[k] = s > 0 ? s : 0.05 * s;
  }
  let out = b3[0];
  for (let k = 0; k < H2_DIM; k++) out += W3[k] * h2Buf[k];
  return out;
}

function forwardFull(model, stateVec, actionVec) {
  const W1 = model.W1, b1 = model.b1;
  const W2 = model.W2, b2 = model.b2;
  const W3 = model.W3, b3 = model.b3;
  const h1 = new Float32Array(H1_DIM);
  for (let j = 0; j < H1_DIM; j++) {
    let s = b1[j];
    const row = j * INPUT_DIM;
    for (let i = 0; i < STATE_DIM; i++) s += W1[row + i] * stateVec[i];
    const aBase = row + STATE_DIM;
    for (let i = 0; i < ACTION_DIM; i++) s += W1[aBase + i] * actionVec[i];
    h1[j] = s > 0 ? s : 0.05 * s;
  }
  const h2 = new Float32Array(H2_DIM);
  for (let k = 0; k < H2_DIM; k++) {
    let s = b2[k];
    const row = k * H1_DIM;
    for (let j = 0; j < H1_DIM; j++) s += W2[row + j] * h1[j];
    h2[k] = s > 0 ? s : 0.05 * s;
  }
  let out = b3[0];
  for (let k = 0; k < H2_DIM; k++) out += W3[k] * h2[k];
  return out;
}

function quantizeModelToJson(model, metadata) {
  const names = ['W1', 'b1', 'W2', 'b2', 'W3', 'b3'];
  let totalElems = 0;
  for (const nm of names) totalElems += model[nm].length;
  const qBuf = new Int16Array(totalElems);
  const scales = {};
  const lengths = {};
  let off = 0;
  for (const nm of names) {
    const arr = model[nm];
    let maxAbs = 0;
    for (let i = 0; i < arr.length; i++) {
      const v = Math.abs(arr[i]);
      if (v > maxAbs) maxAbs = v;
    }
    const scale = maxAbs > 0 ? (maxAbs / 32767) : 1;
    scales[nm] = +scale.toPrecision(8);
    lengths[nm] = arr.length;
    const inv = 1 / scale;
    for (let i = 0; i < arr.length; i++) {
      let q = Math.round(arr[i] * inv);
      if (q > 32767) q = 32767;
      else if (q < -32767) q = -32767;
      qBuf[off++] = q;
    }
  }
  const bytes = Buffer.from(qBuf.buffer, qBuf.byteOffset, qBuf.byteLength);
  return {
    version: 1,
    arch: [INPUT_DIM, H1_DIM, H2_DIM, OUT_DIM],
    activation: 'leaky_relu_0.05',
    quant: 'int16_sym_per_tensor',
    scales,
    lengths,
    data: bytes.toString('base64'),
    meta: metadata || {}
  };
}

function deserializeModelFromJson(jsonObj) {
  if (!jsonObj || !Array.isArray(jsonObj.arch) || typeof jsonObj.data !== 'string') {
    throw new Error('Invalid NN weights JSON');
  }
  const raw = Buffer.from(jsonObj.data, 'base64');
  const ab = new ArrayBuffer(raw.byteLength);
  new Uint8Array(ab).set(raw);
  const qBuf = new Int16Array(ab);
  const names = ['W1', 'b1', 'W2', 'b2', 'W3', 'b3'];
  const model = { arch: jsonObj.arch.slice(), meta: jsonObj.meta || {} };
  let off = 0;
  for (const nm of names) {
    const len = jsonObj.lengths[nm];
    const scale = jsonObj.scales[nm];
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) out[i] = qBuf[off++] * scale;
    model[nm] = out;
  }
  return model;
}

function loadFrozenModel() {
  if (frozenModelCache) return frozenModelCache;
  const obj = JSON.parse(fs.readFileSync(WEIGHTS_PATH, 'utf8'));
  frozenModelCache = deserializeModelFromJson(obj);
  return frozenModelCache;
}

function loadFrozenModelV2() {
  if (frozenModelV2Cache) return frozenModelV2Cache;
  const obj = JSON.parse(fs.readFileSync(path.join(__dirname, 'nn-weights-v2.json'), 'utf8'));
  frozenModelV2Cache = deserializeModelFromJson(obj);
  return frozenModelV2Cache;
}

function loadFrozenModelV3() {
  if (frozenModelV3Cache) return frozenModelV3Cache;
  const lead = deserializeModelFromJson(JSON.parse(fs.readFileSync(path.join(__dirname, 'nn-weights-v3-lead.json'), 'utf8')));
  const follow = deserializeModelFromJson(JSON.parse(fs.readFileSync(path.join(__dirname, 'nn-weights-v3-follow.json'), 'utf8')));
  frozenModelV3Cache = Object.freeze({ lead, follow });
  return frozenModelV3Cache;
}

module.exports = {
  INPUT_DIM,
  STATE_DIM,
  ACTION_DIM,
  H1_DIM,
  H2_DIM,
  OUT_DIM,
  precomputeStateHidden,
  scoreActionWithCache,
  forwardFull,
  quantizeModelToJson,
  deserializeModelFromJson,
  loadFrozenModel,
  loadFrozenModelV2,
  loadFrozenModelV3
};
