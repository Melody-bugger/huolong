/**
 * 攉龙价值网络离线训练脚本（纯 JS 零依赖）
 * 读取 selfplay JSONL → 85/15 按副牌切分 → Adam + Huber Loss + Early Stopping
 * 输出 value-model.json（< 15KB，权重保留 4 位小数）
 *
 * 用法：npm run ai:train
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

function splitBySeed(samples, trainRatio = 0.85) {
  const seedMap = new Map();
  for (const s of samples) {
    const seed = s.seed;
    if (!seedMap.has(seed)) seedMap.set(seed, []);
    seedMap.get(seed).push(s);
  }
  const seeds = Array.from(seedMap.keys()).sort((a, b) => a - b);
  const rng = createSeededRng(20261219);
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

function createModel(inputDim, rng) {
  return {
    inputDim,
    layers: [
      heInit(32, inputDim, rng, true),
      heInit(16, 32, rng, true),
      heInit(1, 16, rng, false)
    ]
  };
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
 * 反向传播（P0 修复：用 deltaVec 数组 + 复用 g.db[r] 反传）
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
    const y = s.target / 110;
    const { output } = forward(model, s.features);
    const pred = Math.max(-1, Math.min(1, output));
    totalLoss += huberLoss(pred, y, delta);
    const absErr = Math.abs(pred - y);
    const sqErr = (pred - y) * (pred - y);
    totalAbsErr += absErr;
    totalSqErr += sqErr;
    preds.push(pred * 110);
    targets.push(s.target);
  }
  const n = samples.length || 1;
  const mae = totalAbsErr / n;
  const rmse = Math.sqrt(totalSqErr / n);
  const r = pearsonCorrelation(preds, targets);
  return { loss: totalLoss / n, mae, rmse, r };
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
    for (let i = 0; i < layer.w.length; i++) {
      layer.w[i] = Math.round(layer.w[i] * factor) / factor;
    }
    for (let i = 0; i < layer.b.length; i++) {
      layer.b[i] = Math.round(layer.b[i] * factor) / factor;
    }
  }
}

function main() {
  const jsonlPath = path.join(__dirname, '..', '..', 'logs', 'huolong-selfplay.jsonl');
  if (!fs.existsSync(jsonlPath)) {
    console.error('❌ 训练数据不存在，请先运行：node app/scripts/collect-huolong-data.js --deals 400 --explore 0.08 --start 20000');
    process.exit(1);
  }

  console.log('📖 加载训练数据...');
  const allSamples = loadSamples(jsonlPath);
  if (allSamples.length < 50) {
    console.error(`❌ 样本数不足（${allSamples.length} < 50），请增加采集量`);
    process.exit(1);
  }

  const { train, val } = splitBySeed(allSamples);
  console.log(`  总样本: ${allSamples.length} | 训练集: ${train.length} | 验证集: ${val.length}`);
  console.log(`  特征维度: ${FEATURE_COUNT}`);

  const trainMeanTarget = train.reduce((s, x) => s + x.target, 0) / train.length;
  const baselineMAE = train.reduce((s, x) => s + Math.abs(x.target - trainMeanTarget), 0) / train.length;
  const baselineRMSE = Math.sqrt(train.reduce((s, x) => s + (x.target - trainMeanTarget) ** 2, 0) / train.length);
  console.log(`  训练集常数均值基线 MAE: ${baselineMAE.toFixed(2)} | RMSE: ${baselineRMSE.toFixed(2)}`);

  const featMeans = new Array(FEATURE_COUNT).fill(0);
  const featStds = new Array(FEATURE_COUNT).fill(0);
  const targetVals = train.map(s => s.target);
  const tMean = targetVals.reduce((a, b) => a + b, 0) / targetVals.length;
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
  console.log(`  目标分布(train): mean=${tMean.toFixed(1)} std=${tStd.toFixed(1)} min=${Math.min(...targetVals)} max=${Math.max(...targetVals)}`);
  console.log(`  特征均值(train, 前5): ${featMeans.slice(0, 5).map(v => v.toFixed(4)).join(', ')}`);
  console.log(`  特征标准差(train, 前5): ${featStds.slice(0, 5).map(v => v.toFixed(4)).join(', ')}`);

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

  const valBaselineMAE = val.reduce((s, x) => s + Math.abs(x.target / 110 - trainMeanTarget / 110), 0) / val.length;

  const initRng = createSeededRng(42);
  const model = createModel(FEATURE_COUNT, initRng);
  const adamState = createAdamState(model);

  const maxEpochs = 40;
  const patience = 6;
  const batchSize = 128;
  const lrStart = 1e-3;
  const lrEnd = 1e-4;
  const weightDecay = 1e-4;
  const delta = 0.5;

  let bestValMAE = Infinity;
  let bestEpoch = -1;
  let bestWeights = null;
  let noImproveCount = 0;
  const trainRng = createSeededRng(20261219);

  console.log(`\n🏋️ 开始训练（${maxEpochs} epochs, batch=${batchSize}, lr=${lrStart}→${lrEnd}, Huber δ=${delta}）`);

  for (let epoch = 0; epoch < maxEpochs; epoch++) {
    const lr = lrEnd + 0.5 * (lrStart - lrEnd) * (1 + Math.cos(Math.PI * epoch / maxEpochs));

    for (let i = train.length - 1; i > 0; i--) {
      const j = Math.floor(trainRng() * (i + 1));
      [train[i], train[j]] = [train[j], train[i]];
    }

    let epochLoss = 0;
    for (let batchStart = 0; batchStart < train.length; batchStart += batchSize) {
      const batchEnd = Math.min(batchStart + batchSize, train.length);
      const accumGrads = [];
      for (let l = 0; l < model.layers.length; l++) {
        const layer = model.layers[l];
        accumGrads.push({
          dw: new Array(layer.w.length).fill(0),
          db: new Array(layer.b.length).fill(0)
        });
      }

      let sampleCount = 0;
      for (let i = batchStart; i < batchEnd; i++) {
        const s = train[i];
        const y = s.target / 110;
        const { activations } = forward(model, s.features);
        const grads = backward(model, activations, y, delta);
        for (let l = 0; l < model.layers.length; l++) {
          for (let j = 0; j < grads[l].dw.length; j++) accumGrads[l].dw[j] += grads[l].dw[j];
          for (let j = 0; j < grads[l].db.length; j++) accumGrads[l].db[j] += grads[l].db[j];
        }
        epochLoss += huberLoss(Math.max(-1, Math.min(1, activations[activations.length - 1][0])), y, delta);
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
    console.log(`  Epoch ${String(epoch + 1).padStart(2)}/${maxEpochs} | lr=${lr.toFixed(5)} | Train MAE=${trainMetrics.mae.toFixed(3)} RMSE=${trainMetrics.rmse.toFixed(3)} | Val MAE=${valMetrics.mae.toFixed(3)} RMSE=${valMetrics.rmse.toFixed(3)} r=${valMetrics.r.toFixed(3)}`);

    if (valMetrics.mae < bestValMAE - 1e-6) {
      bestValMAE = valMetrics.mae;
      bestEpoch = epoch;
      noImproveCount = 0;
      bestWeights = JSON.parse(JSON.stringify(model));
    } else {
      noImproveCount++;
      if (noImproveCount >= patience) {
        console.log(`  ⏹ Early Stopping: 连续 ${patience} epoch 验证集 MAE 无改善，停止于 epoch ${epoch + 1}`);
        break;
      }
    }
  }

  if (!bestWeights) {
    console.error('❌ 训练失败：未找到有效权重');
    process.exit(1);
  }

  roundWeights(bestWeights);

  const finalValMetrics = evaluate(bestWeights, val, delta);
  const improvement = 1 - finalValMetrics.mae / valBaselineMAE;
  const trainMetrics = evaluate(bestWeights, train, delta);
  console.log(`\n📊 最优模型（epoch ${bestEpoch + 1}）:`);
  console.log(`  Train MAE=${trainMetrics.mae.toFixed(4)} (×110=${(trainMetrics.mae * 110).toFixed(2)}) RMSE=${trainMetrics.rmse.toFixed(4)} r=${trainMetrics.r.toFixed(4)}`);
  console.log(`  Val MAE: ${finalValMetrics.mae.toFixed(4)} (×110=${(finalValMetrics.mae * 110).toFixed(2)}) | RMSE: ${finalValMetrics.rmse.toFixed(4)} | Pearson r: ${finalValMetrics.r.toFixed(4)}`);
  console.log(`  Val 基线 MAE: ${valBaselineMAE.toFixed(4)} | 改善: ${(improvement * 100).toFixed(1)}%`);

  if (improvement < 0.15) {
    console.log(`\n⚠️ 验证集 MAE 改善仅 ${(improvement * 100).toFixed(1)}%（< 15% 阈值），不保存模型文件`);
    console.log('   保留训练工具链供下一轮迭代继续优化');
    return;
  }

  let hasNaN = false;
  for (const layer of bestWeights.layers) {
    for (let i = 0; i < layer.w.length; i++) {
      if (!Number.isFinite(layer.w[i])) { hasNaN = true; break; }
    }
    for (let i = 0; i < layer.b.length; i++) {
      if (!Number.isFinite(layer.b[i])) { hasNaN = true; break; }
    }
  }
  if (hasNaN) {
    console.log('❌ 模型权重包含 NaN/Infinity，拒绝保存');
    return;
  }

  const modelPath = path.join(__dirname, '..', 'games', 'huolong', 'value-model.json');
  const saveObj = { ...bestWeights, featMeans: featMeansRounded, featStds: featStdsRounded };
  const jsonStr = JSON.stringify(saveObj);
  const sizeKB = (Buffer.byteLength(jsonStr, 'utf8') / 1024).toFixed(1);
  console.log(`  模型文件大小: ${sizeKB}KB`);
  if (parseFloat(sizeKB) >= 15) {
    console.log('⚠️ 模型文件 >= 15KB，拒绝保存');
    return;
  }

  fs.writeFileSync(modelPath, jsonStr, 'utf8');
  console.log(`✅ 模型已保存至 ${modelPath}`);
}

if (require.main === module) {
  main();
}

module.exports = { forward, backward, createModel, loadSamples, splitBySeed };
