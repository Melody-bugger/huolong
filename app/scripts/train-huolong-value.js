/**
 * 攉龙价值网络 v2 离线训练脚本（纯 JS 零依赖）
 * Stage 91：24 维特征 → 64(ReLU) → 32(ReLU) → 1(线性)，Adam + Huber Loss + Early Stopping，
 * 90%/10% 按副牌切分；标签 y∈[-1,1]（settlement 口径级差+净分归一化，正利好当前阵营）。
 * 验证集 MSE 明显低于均值基线后导出 value-model.json（version:2 + featureDim:24，20~60KB）。
 *
 * 用法：node app/scripts/train-huolong-value.js [--data path] [--epochs N] [--maxSamples N]
 */
const fs = require('fs');
const path = require('path');
const { FEATURE_COUNT } = require('../games/huolong/value-net');

function createSeededRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function loadSamples(jsonlPath) {
  const content = fs.readFileSync(jsonlPath, 'utf8').trim();
  const lines = content.split('\n').filter(Boolean);
  const samples = [];
  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      if (Array.isArray(obj.features) && obj.features.length === FEATURE_COUNT && Number.isFinite(obj.target)) {
        samples.push(obj);
      }
    } catch (_) { /* skip malformed */ }
  }
  return samples;
}

function splitBySeed(samples, trainRatio = 0.9, splitSeed = 20261219) {
  const seedMap = new Map();
  for (const s of samples) {
    const seed = s.seed;
    if (!seedMap.has(seed)) seedMap.set(seed, []);
    seedMap.get(seed).push(s);
  }
  const seeds = Array.from(seedMap.keys()).sort((a, b) => a - b);
  const rng = createSeededRng(splitSeed);
  for (let i = seeds.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [seeds[i], seeds[j]] = [seeds[j], seeds[i]];
  }
  const splitIdx = Math.round(seeds.length * trainRatio);
  const trainSeeds = new Set(seeds.slice(0, splitIdx));
  const train = [];
  const val = [];
  for (const s of samples) {
    if (trainSeeds.has(s.seed)) train.push(s);
    else val.push(s);
  }
  return { train, val };
}

function heInit(rows, cols, rng, isReluLayer) {
  const std = isReluLayer ? Math.sqrt(2.0 / cols) : Math.sqrt(1.0 / cols);
  const w = new Array(rows * cols);
  for (let i = 0; i < w.length; i++) {
    const u1 = Math.max(1e-8, rng());
    const u2 = rng();
    w[i] = std * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }
  const b = new Array(rows).fill(0);
  return { rows, cols, w, b };
}

function createModel(inputDim, rng, hiddenSizes = [64, 32]) {
  const dims = [inputDim, ...hiddenSizes, 1];
  const layers = [];
  for (let i = 0; i < dims.length - 1; i++) {
    layers.push(heInit(dims[i + 1], dims[i], rng, i < dims.length - 2));
  }
  return { inputDim, layers };
}

function forward(model, features) {
  let input = features;
  const activations = [input];
  for (let l = 0; l < model.layers.length; l++) {
    const layer = model.layers[l];
    const rows = layer.rows;
    const cols = layer.cols;
    const output = new Array(rows);
    const isRelu = l < model.layers.length - 1;
    for (let r = 0; r < rows; r++) {
      let sum = layer.b[r];
      const offset = r * cols;
      for (let c = 0; c < cols; c++) {
        sum += layer.w[offset + c] * input[c];
      }
      output[r] = isRelu ? Math.max(0, sum) : sum;
    }
    input = output;
    activations.push(input);
  }
  return { output: input[0], activations };
}

function huberLoss(pred, target, delta) {
  const diff = pred - target;
  const absDiff = Math.abs(diff);
  if (absDiff <= delta) return 0.5 * diff * diff;
  return delta * (absDiff - 0.5 * delta);
}

function huberGrad(pred, target, delta) {
  const diff = pred - target;
  if (Math.abs(diff) <= delta) return diff;
  return delta * Math.sign(diff);
}

/**
 * 反向传播（用 deltaVec 数组 + 复用 g.db[r] 反传）
 */
function backward(model, activations, target, delta) {
  const numLayers = model.layers.length;
  const grads = [];
  for (let l = 0; l < numLayers; l++) {
    const layer = model.layers[l];
    grads.push({
      dw: new Array(layer.w.length).fill(0),
      db: new Array(layer.b.length).fill(0)
    });
  }

  const rawOutput = activations[numLayers][0];
  let deltaVec = [huberGrad(rawOutput, target, delta)];

  for (let l = numLayers - 1; l >= 0; l--) {
    const layer = model.layers[l];
    const actPrev = activations[l];
    const actThis = activations[l + 1];
    const isRelu = l < numLayers - 1;
    const g = grads[l];

    for (let r = 0; r < layer.rows; r++) {
      const localGrad = (isRelu && actThis[r] <= 0) ? 0 : deltaVec[r];
      g.db[r] = localGrad;
      const offset = r * layer.cols;
      for (let c = 0; c < layer.cols; c++) {
        g.dw[offset + c] = localGrad * actPrev[c];
      }
    }

    if (l > 0) {
      const newDelta = new Array(layer.cols).fill(0);
      for (let r = 0; r < layer.rows; r++) {
        const lg = g.db[r];
        if (lg === 0) continue;
        const offset = r * layer.cols;
        for (let c = 0; c < layer.cols; c++) {
          newDelta[c] += lg * layer.w[offset + c];
        }
      }
      deltaVec = newDelta;
    }
  }
  return grads;
}

function applyAdam(model, adamState, grads, lr, weightDecay) {
  const beta1 = 0.9;
  const beta2 = 0.999;
  const eps = 1e-8;
  adamState.t++;

  for (let l = 0; l < model.layers.length; l++) {
    const layer = model.layers[l];
    const g = grads[l];
    const state = adamState.layers[l];

    for (let i = 0; i < layer.w.length; i++) {
      const grad = g.dw[i] + weightDecay * layer.w[i];
      state.mw[i] = beta1 * state.mw[i] + (1 - beta1) * grad;
      state.vw[i] = beta2 * state.vw[i] + (1 - beta2) * grad * grad;
      const mHat = state.mw[i] / (1 - Math.pow(beta1, adamState.t));
      const vHat = state.vw[i] / (1 - Math.pow(beta2, adamState.t));
      layer.w[i] -= lr * mHat / (Math.sqrt(vHat) + eps);
      if (!Number.isFinite(layer.w[i])) {
        throw new Error(`Non-finite weight at layer ${l} index ${i}: ${layer.w[i]}`);
      }
    }
    for (let i = 0; i < layer.b.length; i++) {
      const grad = g.db[i];
      state.mb[i] = beta1 * state.mb[i] + (1 - beta1) * grad;
      state.vb[i] = beta2 * state.vb[i] + (1 - beta2) * grad * grad;
      const mHat = state.mb[i] / (1 - Math.pow(beta1, adamState.t));
      const vHat = state.vb[i] / (1 - Math.pow(beta2, adamState.t));
      layer.b[i] -= lr * mHat / (Math.sqrt(vHat) + eps);
      if (!Number.isFinite(layer.b[i])) {
        throw new Error(`Non-finite bias at layer ${l} index ${i}: ${layer.b[i]}`);
      }
    }
  }
}

function createAdamState(model) {
  return {
    t: 0,
    layers: model.layers.map(layer => ({
      mw: new Array(layer.w.length).fill(0),
      vw: new Array(layer.w.length).fill(0),
      mb: new Array(layer.b.length).fill(0),
      vb: new Array(layer.b.length).fill(0)
    }))
  };
}

function evaluate(model, samples, delta) {
  let totalLoss = 0;
  let totalAbsErr = 0;
  let totalSqErr = 0;
  const preds = [];
  const targets = [];
  for (const s of samples) {
    const y = s.target;
    const { output } = forward(model, s.features);
    const pred = Math.max(-1, Math.min(1, output));
    totalLoss += huberLoss(pred, y, delta);
    totalAbsErr += Math.abs(pred - y);
    totalSqErr += (pred - y) * (pred - y);
    preds.push(pred);
    targets.push(y);
  }
  const n = samples.length || 1;
  return { loss: totalLoss / n, mae: totalAbsErr / n, mse: totalSqErr / n, rmse: Math.sqrt(totalSqErr / n), r: pearsonCorrelation(preds, targets) };
}

function pearsonCorrelation(xs, ys) {
  const n = xs.length;
  if (n < 2) return 0;
  let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0, sumY2 = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
    sumXY += xs[i] * ys[i];
    sumX2 += xs[i] * xs[i];
    sumY2 += ys[i] * ys[i];
  }
  const num = n * sumXY - sumX * sumY;
  const den = Math.sqrt((n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY));
  return den > 0 ? num / den : 0;
}

function roundWeights(model, decimals = 4) {
  const factor = Math.pow(10, decimals);
  for (const layer of model.layers) {
    for (let i = 0; i < layer.w.length; i++) layer.w[i] = Math.round(layer.w[i] * factor) / factor;
    for (let i = 0; i < layer.b.length; i++) layer.b[i] = Math.round(layer.b[i] * factor) / factor;
  }
}

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = { data: null, epochs: 40, maxSamples: 0, out: null, hidden: null };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--data' && args[i + 1]) opts.data = args[i + 1];
    if (args[i] === '--epochs' && args[i + 1]) opts.epochs = Math.max(1, parseInt(args[i + 1], 10));
    if (args[i] === '--maxSamples' && args[i + 1]) opts.maxSamples = Math.max(0, parseInt(args[i + 1], 10));
    if (args[i] === '--out' && args[i + 1]) opts.out = args[i + 1];
    if (args[i] === '--hidden' && args[i + 1]) {
      const arr = String(args[i + 1]).split(',').map(x => parseInt(x, 10)).filter(n => Number.isInteger(n) && n > 0);
      if (arr.length > 0) opts.hidden = arr;
    }
  }
  return opts;
}

function main() {
  const opts = parseArgs();
  const jsonlPath = opts.data || path.join(__dirname, '..', '..', 'logs', 'huolong-selfplay.jsonl');
  if (!fs.existsSync(jsonlPath)) {
    console.error('训练数据不存在，请先运行：node app/scripts/collect-huolong-data.js --deals 1500 --start 20000');
    process.exit(1);
  }

  console.log('加载训练数据...');
  let allSamples = loadSamples(jsonlPath);
  if (opts.maxSamples > 0 && allSamples.length > opts.maxSamples) {
    const rngSub = createSeededRng(777);
    for (let i = allSamples.length - 1; i > 0; i--) {
      const j = Math.floor(rngSub() * (i + 1));
      [allSamples[i], allSamples[j]] = [allSamples[j], allSamples[i]];
    }
    allSamples = allSamples.slice(0, opts.maxSamples);
  }
  if (allSamples.length < 50) {
    console.error(`样本数不足（${allSamples.length} < 50），请增加采集量`);
    process.exit(1);
  }

  const { train, val } = splitBySeed(allSamples, 0.9);
  console.log(`  总样本: ${allSamples.length} | 训练集: ${train.length} | 验证集: ${val.length}`);
  console.log(`  特征维度: ${FEATURE_COUNT}`);

  const trainMeanTarget = train.reduce((s, x) => s + x.target, 0) / train.length;
  const valMeanTarget = val.reduce((s, x) => s + x.target, 0) / Math.max(1, val.length);
  const meanBaselineMse = val.reduce((s, x) => s + (x.target - valMeanTarget) ** 2, 0) / Math.max(1, val.length);
  const trainMeanBaselineMse = train.reduce((s, x) => s + (x.target - trainMeanTarget) ** 2, 0) / train.length;
  console.log(`  训练集常数均值基线 MSE: ${trainMeanBaselineMse.toFixed(5)}`);
  console.log(`  验证集常数均值基线 MSE: ${meanBaselineMse.toFixed(5)}（val mean=${valMeanTarget.toFixed(4)}）`);

  const featMeans = new Array(FEATURE_COUNT).fill(0);
  const featStds = new Array(FEATURE_COUNT).fill(0);
  const targetVals = train.map(s => s.target);
  const tMean = trainMeanTarget;
  const tStd = Math.sqrt(targetVals.reduce((a, b) => a + (b - tMean) ** 2, 0) / targetVals.length);
  for (const s of train) for (let i = 0; i < FEATURE_COUNT; i++) featMeans[i] += s.features[i];
  for (let i = 0; i < FEATURE_COUNT; i++) featMeans[i] /= train.length;
  for (const s of train) for (let i = 0; i < FEATURE_COUNT; i++) featStds[i] += (s.features[i] - featMeans[i]) ** 2;
  for (let i = 0; i < FEATURE_COUNT; i++) {
    featStds[i] = Math.sqrt(featStds[i] / train.length);
    if (featStds[i] < 1e-6) featStds[i] = 1;
  }
  const featMeansRounded = featMeans.map(v => Math.round(v * 1e4) / 1e4);
  const featStdsRounded = featStds.map(v => Math.round(v * 1e4) / 1e4);
  let tMin = Infinity;
  let tMax = -Infinity;
  for (const v of targetVals) { if (v < tMin) tMin = v; if (v > tMax) tMax = v; }
  console.log(`  目标分布(train): mean=${tMean.toFixed(4)} std=${tStd.toFixed(4)} min=${tMin} max=${tMax}`);

  for (const s of train) {
    for (let i = 0; i < FEATURE_COUNT; i++) {
      s.features[i] = (s.features[i] - featMeansRounded[i]) / (featStdsRounded[i] >= 1e-6 ? featStdsRounded[i] : 1);
    }
  }
  for (const s of val) {
    for (let i = 0; i < FEATURE_COUNT; i++) {
      s.features[i] = (s.features[i] - featMeansRounded[i]) / (featStdsRounded[i] >= 1e-6 ? featStdsRounded[i] : 1);
    }
  }

  const initRng = createSeededRng(42);
  const hiddenSizes = opts.hidden || [128, 64];
  const model = createModel(FEATURE_COUNT, initRng, hiddenSizes);
  const adamState = createAdamState(model);

  const maxEpochs = opts.epochs;
  const patience = 6;
  const batchSize = 128;
  const lrStart = 1e-3;
  const lrEnd = 1e-4;
  const weightDecay = 1e-4;
  const delta = 0.5;

  let bestValMSE = Infinity;
  let bestEpoch = -1;
  let bestWeights = null;
  let noImproveCount = 0;
  const trainRng = createSeededRng(20261219);

  console.log(`\n开始训练（${maxEpochs} epochs, batch=${batchSize}, lr=${lrStart}→${lrEnd}, Huber δ=${delta}, 24→64→32→1）`);

  const epochStart = Date.now();
  for (let epoch = 0; epoch < maxEpochs; epoch++) {
    const lr = lrEnd + 0.5 * (lrStart - lrEnd) * (1 + Math.cos(Math.PI * epoch / maxEpochs));

    for (let i = train.length - 1; i > 0; i--) {
      const j = Math.floor(trainRng() * (i + 1));
      [train[i], train[j]] = [train[j], train[i]];
    }

    for (let batchStart = 0; batchStart < train.length; batchStart += batchSize) {
      const batchEnd = Math.min(batchStart + batchSize, train.length);
      const accumGrads = model.layers.map(l => ({ dw: new Array(l.w.length).fill(0), db: new Array(l.b.length).fill(0) }));
      let sampleCount = 0;
      for (let i = batchStart; i < batchEnd; i++) {
        const s = train[i];
        const { activations } = forward(model, s.features);
        const grads = backward(model, activations, s.target, delta);
        for (let l = 0; l < model.layers.length; l++) {
          for (let j = 0; j < grads[l].dw.length; j++) accumGrads[l].dw[j] += grads[l].dw[j];
          for (let j = 0; j < grads[l].db.length; j++) accumGrads[l].db[j] += grads[l].db[j];
        }
        sampleCount++;
      }
      for (let l = 0; l < model.layers.length; l++) {
        for (let j = 0; j < accumGrads[l].dw.length; j++) accumGrads[l].dw[j] /= sampleCount;
        for (let j = 0; j < accumGrads[l].db.length; j++) accumGrads[l].db[j] /= sampleCount;
      }
      let globalNormSq = 0;
      for (let l = 0; l < model.layers.length; l++) {
        for (let j = 0; j < accumGrads[l].dw.length; j++) globalNormSq += accumGrads[l].dw[j] ** 2;
        for (let j = 0; j < accumGrads[l].db.length; j++) globalNormSq += accumGrads[l].db[j] ** 2;
      }
      const globalNorm = Math.sqrt(globalNormSq);
      if (globalNorm > 10.0) {
        const scale = 10.0 / globalNorm;
        for (let l = 0; l < model.layers.length; l++) {
          for (let j = 0; j < accumGrads[l].dw.length; j++) accumGrads[l].dw[j] *= scale;
          for (let j = 0; j < accumGrads[l].db.length; j++) accumGrads[l].db[j] *= scale;
        }
      }
      applyAdam(model, adamState, accumGrads, lr, weightDecay);
    }

    const trainMetrics = evaluate(model, train, delta);
    const valMetrics = evaluate(model, val, delta);
    console.log(`  Epoch ${String(epoch + 1).padStart(2)}/${maxEpochs} | lr=${lr.toFixed(5)} | Train MSE=${trainMetrics.mse.toFixed(4)} MAE=${trainMetrics.mae.toFixed(4)} | Val MSE=${valMetrics.mse.toFixed(4)} MAE=${valMetrics.mae.toFixed(4)} r=${valMetrics.r.toFixed(3)} | ${((Date.now() - epochStart) / 1000).toFixed(0)}s`);

    if (valMetrics.mse < bestValMSE - 1e-6) {
      bestValMSE = valMetrics.mse;
      bestEpoch = epoch;
      noImproveCount = 0;
      bestWeights = JSON.parse(JSON.stringify(model));
    } else {
      noImproveCount++;
      if (noImproveCount >= patience) {
        console.log(`  Early Stopping: 连续 ${patience} epoch 验证集 MSE 无改善，停止于 epoch ${epoch + 1}`);
        break;
      }
    }
  }

  if (!bestWeights) {
    console.error('训练失败：未找到有效权重');
    process.exit(1);
  }

  roundWeights(bestWeights);

  const finalValMetrics = evaluate(bestWeights, val, delta);
  const trainMetrics = evaluate(bestWeights, train, delta);
  const mseImprovement = 1 - finalValMetrics.mse / meanBaselineMse;
  console.log(`\n最优模型（epoch ${bestEpoch + 1}）:`);
  console.log(`  Train MSE=${trainMetrics.mse.toFixed(5)} MAE=${trainMetrics.mae.toFixed(5)} r=${trainMetrics.r.toFixed(4)}`);
  console.log(`  Val   MSE=${finalValMetrics.mse.toFixed(5)} MAE=${finalValMetrics.mae.toFixed(5)} RMSE=${finalValMetrics.rmse.toFixed(5)} r=${finalValMetrics.r.toFixed(4)}`);
  console.log(`  Val 均值基线 MSE=${meanBaselineMse.toFixed(5)} → MSE 改善 ${(mseImprovement * 100).toFixed(1)}%`);

  if (mseImprovement < 0.10) {
    console.log(`\n验证集 MSE 改善仅 ${(mseImprovement * 100).toFixed(1)}%（< 10% 阈值），不保存模型文件`);
    return;
  }

  let hasNaN = false;
  for (const layer of bestWeights.layers) {
    for (let i = 0; i < layer.w.length; i++) if (!Number.isFinite(layer.w[i])) { hasNaN = true; break; }
    for (let i = 0; i < layer.b.length; i++) if (!Number.isFinite(layer.b[i])) { hasNaN = true; break; }
  }
  if (hasNaN) {
    console.log('模型权重包含 NaN/Infinity，拒绝保存');
    return;
  }

  const modelPath = opts.out || path.join(__dirname, '..', 'games', 'huolong', 'value-model.json');
  const saveObj = {
    version: 2,
    featureDim: FEATURE_COUNT,
    inputDim: FEATURE_COUNT,
    ...bestWeights,
    featMeans: featMeansRounded,
    featStds: featStdsRounded,
    metrics: {
      valMse: Number(finalValMetrics.mse.toFixed(5)),
      meanBaselineMse: Number(meanBaselineMse.toFixed(5)),
      mseImprovement: Number(mseImprovement.toFixed(4)),
      valR: Number(finalValMetrics.r.toFixed(4)),
      samples: allSamples.length
    }
  };
  const jsonStr = JSON.stringify(saveObj);
  const sizeKB = Buffer.byteLength(jsonStr, 'utf8') / 1024;
  console.log(`  模型文件大小: ${sizeKB.toFixed(1)}KB`);
  if (sizeKB > 60) {
    console.log('模型文件 > 60KB，拒绝保存');
    return;
  }

  fs.writeFileSync(modelPath, jsonStr, 'utf8');
  console.log(`模型已保存至 ${modelPath}`);
}

if (require.main === module) {
  main();
}

module.exports = { forward, backward, createModel, loadSamples, splitBySeed, evaluate };
