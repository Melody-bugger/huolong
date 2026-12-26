// Stage 120 Wave 1B: Multi-worker self-play + pure-JS Mini-Batch Adam trainer (exploreStrategy: deterministic_uniform_alt)
'use strict';

const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const TRAIN_SEEDS = [20260201, 20260202, 20260203, 20260204, 20260205, 20260206, 20260207, 20260208];
const VAL_SEEDS = [20260209];
const DEV_SEEDS = [20261224, 20261225];
let FORBIDDEN_LIST = DEV_SEEDS.slice();
if (isMainThread) {
  const { ALL_RESERVED_HOLDOUT_SEEDS } = require('./tune-huolong-weights');
  FORBIDDEN_LIST = [...new Set([...ALL_RESERVED_HOLDOUT_SEEDS, ...DEV_SEEDS])];
  const forbidden = new Set(FORBIDDEN_LIST);
  for (const s of [...TRAIN_SEEDS, ...VAL_SEEDS]) {
    if (!Number.isInteger(s) || forbidden.has(s)) { console.error(`FATAL: forbidden seed ${s}`); process.exit(1); }
  }
}

const sim = require('./benchmark-sim');
const fk = require('../games/huolong/ai/fast-kernel');
const rules = require('../games/huolong/rules');
const bot = require('../games/huolong/bot');
const { NN_STATE_DIM, NN_ACTION_DIM, NN_TOTAL_DIM, encodeStateFeatures, encodeActionFeatures } = require('../games/huolong/ai/nn-features');
const { INPUT_DIM, H1_DIM, H2_DIM, forwardFull, quantizeModelToJson, deserializeModelFromJson } = require('../games/huolong/ai/nn-mlp');

const WEIGHTS_OUT = path.join(__dirname, '../games/huolong/ai/nn-weights-v1.json');
const PAIRS_PER_SEED = 40;
const POS = ['top', 'left', 'bottom', 'right'];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function randn(rng) {
  const u1 = Math.max(1e-7, rng()), u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function createInitialModel(seed) {
  const rng = mulberry32(seed || 20260200);
  const init = (len, fanIn) => {
    const a = new Float32Array(len), std = Math.sqrt(2 / fanIn);
    for (let i = 0; i < len; i++) a[i] = randn(rng) * std;
    return a;
  };
  return {
    W1: init(H1_DIM * INPUT_DIM, INPUT_DIM),
    b1: new Float32Array(H1_DIM),
    W2: init(H2_DIM * H1_DIM, H1_DIM),
    b2: new Float32Array(H2_DIM),
    W3: init(H2_DIM, H2_DIM),
    b3: new Float32Array(1)
  };
}

function createAdamState(model) {
  const m = {}, v = {};
  for (const k of ['W1', 'b1', 'W2', 'b2', 'W3', 'b3']) {
    m[k] = new Float32Array(model[k].length);
    v[k] = new Float32Array(model[k].length);
  }
  return { m, v, t: 0 };
}

function adamStep(model, grads, adam, lr, weightDecay, batchLen) {
  adam.t++;
  const b1 = 0.9, b2 = 0.999, eps = 1e-8;
  const bc1 = 1 - Math.pow(b1, adam.t);
  const bc2 = 1 - Math.pow(b2, adam.t);
  const invB = 1 / batchLen;
  for (const k of ['W1', 'b1', 'W2', 'b2', 'W3', 'b3']) {
    const w = model[k], g = grads[k], mk = adam.m[k], vk = adam.v[k];
    const isW = k[0] === 'W';
    for (let i = 0; i < w.length; i++) {
      let gi = g[i] * invB;
      if (gi > 5) gi = 5; else if (gi < -5) gi = -5;
      if (isW) gi += weightDecay * w[i];
      const mi = b1 * mk[i] + (1 - b1) * gi;
      const vi = b2 * vk[i] + (1 - b2) * gi * gi;
      mk[i] = mi; vk[i] = vi;
      w[i] -= lr * (mi / bc1) / (Math.sqrt(vi / bc2) + eps);
      g[i] = 0;
    }
  }
}

function trainMiniBatchAdam(model, X, Y, count, opts) {
  const o = opts || {};
  const epochs = o.epochs || 25, batchSize = o.batchSize || 128;
  let lr = o.lr || 0.002;
  const wd = o.weightDecay != null ? o.weightDecay : 1e-4;
  const rng = mulberry32(o.seed || 20260299);
  const dim = o.dim || NN_TOTAL_DIM;
  const adam = createAdamState(model);
  const grads = {
    W1: new Float32Array(model.W1.length), b1: new Float32Array(H1_DIM),
    W2: new Float32Array(model.W2.length), b2: new Float32Array(H2_DIM),
    W3: new Float32Array(model.W3.length), b3: new Float32Array(1)
  };
  const idx = new Int32Array(count);
  for (let i = 0; i < count; i++) idx[i] = i;
  const h1 = new Float32Array(H1_DIM), h1Pre = new Float32Array(H1_DIM);
  const h2 = new Float32Array(H2_DIM), h2Pre = new Float32Array(H2_DIM);
  const dH1 = new Float32Array(H1_DIM), dH2 = new Float32Array(H2_DIM);
  const W1 = model.W1, b1 = model.b1, W2 = model.W2, b2 = model.b2, W3 = model.W3, b3 = model.b3;
  const gW1 = grads.W1, gb1 = grads.b1, gW2 = grads.W2, gb2 = grads.b2, gW3 = grads.W3, gb3 = grads.b3;

  for (let ep = 1; ep <= epochs; ep++) {
    if (ep === 15 || ep === 20) lr *= 0.5;
    for (let i = count - 1; i > 0; i--) {
      const j = (rng() * (i + 1)) | 0, t = idx[i]; idx[i] = idx[j]; idx[j] = t;
    }
    let sqErr = 0;
    for (let st = 0; st < count; st += batchSize) {
      const end = Math.min(count, st + batchSize);
      const bLen = end - st;
      for (let bi = st; bi < end; bi++) {
        const si = idx[bi], xOff = si * dim;
        for (let j = 0; j < H1_DIM; j++) {
          let s = b1[j], row = j * dim;
          for (let i = 0; i < dim; i++) s += W1[row + i] * X[xOff + i];
          h1Pre[j] = s; h1[j] = s > 0 ? s : 0.05 * s;
        }
        for (let k = 0; k < H2_DIM; k++) {
          let s = b2[k], row = k * H1_DIM;
          for (let j = 0; j < H1_DIM; j++) s += W2[row + j] * h1[j];
          h2Pre[k] = s; h2[k] = s > 0 ? s : 0.05 * s;
        }
        let out = b3[0];
        for (let k = 0; k < H2_DIM; k++) out += W3[k] * h2[k];
        const err = out - Y[si];
        sqErr += err * err;
        const dOut = 2 * err;
        gb3[0] += dOut;
        for (let k = 0; k < H2_DIM; k++) {
          gW3[k] += dOut * h2[k];
          dH2[k] = dOut * W3[k] * (h2Pre[k] > 0 ? 1 : 0.05);
        }
        for (let j = 0; j < H1_DIM; j++) dH1[j] = 0;
        for (let k = 0; k < H2_DIM; k++) {
          const dk = dH2[k], row = k * H1_DIM;
          gb2[k] += dk;
          for (let j = 0; j < H1_DIM; j++) { gW2[row + j] += dk * h1[j]; dH1[j] += dk * W2[row + j]; }
        }
        for (let j = 0; j < H1_DIM; j++) {
          const dj = dH1[j] * (h1Pre[j] > 0 ? 1 : 0.05), row = j * dim;
          gb1[j] += dj;
          for (let i = 0; i < dim; i++) gW1[row + i] += dj * X[xOff + i];
        }
      }
      adamStep(model, grads, adam, lr, wd, bLen);
    }
    if (o.onEpoch) o.onEpoch(ep, Math.sqrt(sqErr / count));
  }
}

function pickExploreMove(moveBuf, count, curCode, hand, rng) {
  const altMoves = [];
  for (let k = 0; k < count; k++) {
    if (moveBuf[k] !== curCode) altMoves.push(moveBuf[k]);
  }
  if (!altMoves.length) return null;
  const pick = altMoves[(rng() * altMoves.length) | 0];
  const alt = fk.moveCodeToCards(pick, hand);
  return alt.length ? alt : null;
}

function assertWorkerSeedAllowed(data) {
  if (!data || !Number.isInteger(data.seed)) {
    throw new Error(`Worker seed guard: invalid seed (${data && data.seed})`);
  }
  if (!Array.isArray(data.forbiddenSeeds) || data.forbiddenSeeds.length < 30) {
    throw new Error('Worker seed guard: missing or incomplete forbiddenSeeds list');
  }
  const blocked = new Set([...DEV_SEEDS, ...data.forbiddenSeeds]);
  if (blocked.has(data.seed)) {
    throw new Error(`Worker seed guard: forbidden seed ${data.seed}`);
  }
}

function runWorkerCollect(seed, pairs, exploreRate) {
  const rng = mulberry32(seed * 7919 + (exploreRate > 0 ? 17 : 3));
  const flags = sim.buildProductionEvalFlags();
  const sBuf = new Float32Array(NN_STATE_DIM);
  const aBuf = new Float32Array(NN_ACTION_DIM);
  const xList = [], yList = [];
  const moveBuf = new Int32Array(64);
  for (let p = 0; p < pairs; p++) {
    const deal = sim.generateDuplexDeal(p, seed);
    for (let leg = 0; leg < 2; leg++) {
      const hands = [0, 1, 2, 3].map(s => (deal.hands[POS[(s + leg) % 4]] || []).map(c => ({ ...c })));
      const bottom = (deal.bottomCards || []).map(c => ({ ...c }));
      const trumpSuit = deal.trumpSuit, levelRank = deal.currentLevel;
      const meta = fk.createKernelMeta(trumpSuit, levelRank);
      const playedHistory = [];
      let curLeader = 0, curDefPts = 0;
      const recs = [];
      while (hands[0].length > 0) {
        const roundPlays = [];
        for (let off = 0; off < 4; off++) {
          const seat = (curLeader + off) & 3, pos = POS[seat], hand = hands[seat];
          const gs = {
            trumpSuit, currentLevel: levelRank, bankerPosition: 'top',
            playedHistory, roundPlays, idleScore: curDefPts,
            bottomCards: seat === 0 ? bottom : null,
            visibleBottomCards: seat === 0 ? bottom : null,
            handCounts: { top: hands[0].length, left: hands[1].length, bottom: hands[2].length, right: hands[3].length }
          };
          const ctx = encodeStateFeatures(gs, seat, hand, null, meta, sBuf);
          const res = bot.getHintCards({ position: pos, seat, hand }, gs, {
            isVip: true, algoVersion: 'v5', aiFlags: flags, worldCount: 6, maxThinkMs: 80
          });
          const pickIds = new Set((res && res.cardIds) || []);
          let played = hand.filter(c => pickIds.has(c.id));
          if (!played.length) played = hand.slice(0, roundPlays.length ? roundPlays[0].cards.length : 1);
          if (exploreRate > 0 && rng() < exploreRate) {
            const hC = fk.cardsToCounts(hand);
            const gn = roundPlays.length
              ? fk.generateLegalFollowMoves(hC, fk.cardsToMoveCode(roundPlays[0].cards), meta, moveBuf, 12)
              : fk.generateLegalLeadMoves(hC, meta, moveBuf);
            const curCode = fk.cardsToMoveCode(played);
            const alt = pickExploreMove(moveBuf, gn, curCode, hand, rng);
            if (alt) played = alt;
          }
          encodeActionFeatures(played, ctx, meta, aBuf);
          const row = new Float32Array(NN_TOTAL_DIM);
          row.set(sBuf, 0); row.set(aBuf, NN_STATE_DIM);
          recs.push({ row, myIsDef: (seat & 1) === 1, curDefPts });
          const remIds = new Set(played.map(c => c.id));
          hands[seat] = hand.filter(c => !remIds.has(c.id));
          roundPlays.push({ position: pos, seat, cards: played });
        }
        const wr = fk.resolveTrickWinner(
          fk.cardsToMoveCode(roundPlays[0].cards), fk.cardsToMoveCode(roundPlays[1].cards),
          fk.cardsToMoveCode(roundPlays[2].cards), fk.cardsToMoveCode(roundPlays[3].cards), curLeader, meta
        );
        const winner = wr & 3, winDef = (winner & 1) === 1;
        if (winDef) curDefPts += wr >>> 2;
        playedHistory.push({ leader: curLeader, plays: roundPlays, cards: roundPlays.flatMap(rp => rp.cards) });
        curLeader = winner;
        if (hands[0].length === 0) {
          const botScore = bottom.reduce((s, c) => s + (rules.getCardScore ? rules.getCardScore(c.value) : 0), 0);
          const finalDefPts = curDefPts + (winDef ? botScore : 0);
          for (const r of recs) {
            const diff = finalDefPts - r.curDefPts;
            xList.push(r.row);
            yList.push((r.myIsDef ? diff : -diff) / 100);
          }
        }
      }
    }
  }
  const X = new Float32Array(xList.length * NN_TOTAL_DIM);
  const Y = new Float32Array(xList.length);
  for (let i = 0; i < xList.length; i++) { X.set(xList[i], i * NN_TOTAL_DIM); Y[i] = yList[i]; }
  return { count: xList.length, X, Y };
}

function evalModel(model, X, Y, count) {
  const preds = new Float32Array(count);
  let sumY = 0, sumY2 = 0, sq = 0;
  const sV = new Float32Array(NN_STATE_DIM), aV = new Float32Array(NN_ACTION_DIM);
  for (let i = 0; i < count; i++) {
    const o = i * NN_TOTAL_DIM;
    sV.set(X.subarray(o, o + NN_STATE_DIM));
    aV.set(X.subarray(o + NN_STATE_DIM, o + NN_TOTAL_DIM));
    const p = forwardFull(model, sV, aV);
    preds[i] = p;
    const y = Y[i], e = p - y;
    sq += e * e; sumY += y; sumY2 += y * y;
  }
  const rmse = Math.sqrt(sq / count) * 100;
  const meanY = sumY / count, sst = sumY2 - count * meanY * meanY;
  const r2 = sst > 0 ? 1 - sq / sst : 0;
  const naiveRmse = Math.sqrt(Math.max(0, sst) / count) * 100;
  return { rmse, r2, naiveRmse, preds };
}

if (!isMainThread) {
  assertWorkerSeedAllowed(workerData);
  const res = runWorkerCollect(workerData.seed, workerData.pairs, workerData.exploreRate);
  const xBuf = res.X.buffer, yBuf = res.Y.buffer;
  parentPort.postMessage({ count: res.count, xBuf, yBuf }, [xBuf, yBuf]);
} else if (require.main === module) {
  (async () => {
    const runSeed = (seed, exp) => new Promise((resolve, reject) => {
      const w = new Worker(__filename, { workerData: { seed, pairs: PAIRS_PER_SEED, exploreRate: exp, forbiddenSeeds: FORBIDDEN_LIST } });
      w.once('message', msg => resolve({ count: msg.count, X: new Float32Array(msg.xBuf), Y: new Float32Array(msg.yBuf) }));
      w.once('error', reject);
    });
    const tParts = await Promise.all(TRAIN_SEEDS.map(s => runSeed(s, 0.12)));
    const vRes = await runSeed(VAL_SEEDS[0], 0);
    let tCount = 0; for (const p of tParts) tCount += p.count;
    const Xtr = new Float32Array(tCount * NN_TOTAL_DIM), Ytr = new Float32Array(tCount);
    let off = 0;
    for (const p of tParts) { Xtr.set(p.X, off * NN_TOTAL_DIM); Ytr.set(p.Y, off); off += p.count; }
    console.log(`Collected trainSamples=${tCount} valSamples=${vRes.count}`);
    if (tCount < 30000 || vRes.count < 4000) { console.error('FATAL: insufficient samples'); process.exit(1); }

    const model = createInitialModel(20260200);
    let best = null, bestRmse = Infinity, bestR2 = -9, naiveRmse = 0;
    trainMiniBatchAdam(model, Xtr, Ytr, tCount, {
      epochs: 25, batchSize: 128, lr: 0.002, weightDecay: 1e-4,
      onEpoch: (ep, trRmseNorm) => {
        const ev = evalModel(model, vRes.X, vRes.Y, vRes.count);
        naiveRmse = ev.naiveRmse;
        console.log(`ep=${ep} trainRmse=${(trRmseNorm * 100).toFixed(2)} valRmse=${ev.rmse.toFixed(2)} valR2=${ev.r2.toFixed(4)}`);
        if (ev.rmse < bestRmse) {
          bestRmse = ev.rmse; bestR2 = ev.r2;
          best = { W1: new Float32Array(model.W1), b1: new Float32Array(model.b1), W2: new Float32Array(model.W2), b2: new Float32Array(model.b2), W3: new Float32Array(model.W3), b3: new Float32Array(model.b3) };
        }
      }
    });
    const evBest = evalModel(best, vRes.X, vRes.Y, vRes.count);
    const order = Array.from({ length: vRes.count }, (_, i) => i).sort((a, b) => evBest.preds[a] - evBest.preds[b]);
    const q = Math.floor(vRes.count / 4);
    let q1 = 0, q4 = 0;
    for (let i = 0; i < q; i++) { q1 += vRes.Y[order[i]]; q4 += vRes.Y[order[vRes.count - 1 - i]]; }
    const qSpread = ((q4 - q1) / q) * 100;

    const jsonObj = quantizeModelToJson(best, {
      exploreStrategy: 'deterministic_uniform_alt',
      trainSeeds: TRAIN_SEEDS, valSeeds: VAL_SEEDS, trainSamples: tCount, valSamples: vRes.count,
      naiveBaselineRmse: +naiveRmse.toFixed(4), valRmse: +bestRmse.toFixed(4), valR2: +bestR2.toFixed(4), q4MinusQ1: +qSpread.toFixed(2)
    });
    const qModel = deserializeModelFromJson(jsonObj);
    const evQ = evalModel(qModel, vRes.X, vRes.Y, vRes.count);
    let maxQErr = 0;
    for (let i = 0; i < vRes.count; i++) { const d = Math.abs(evBest.preds[i] - evQ.preds[i]); if (d > maxQErr) maxQErr = d; }
    jsonObj.meta.quantMaxErr = +maxQErr.toFixed(6);
    const outStr = JSON.stringify(jsonObj) + '\n';
    console.log(JSON.stringify({ ...jsonObj.meta, jsonBytes: Buffer.byteLength(outStr) }, null, 2));
    if (!(bestRmse < naiveRmse * 0.85 && bestR2 >= 0.35 && maxQErr < 0.02)) {
      console.error('FATAL: validation gate failed'); process.exit(1);
    }
    fs.writeFileSync(WEIGHTS_OUT, outStr, 'utf8');
    console.log('Saved weights:', WEIGHTS_OUT);
  })();
}

module.exports = { createInitialModel, createAdamState, adamStep, trainMiniBatchAdam, pickExploreMove, assertWorkerSeedAllowed };
