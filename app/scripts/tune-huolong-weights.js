/**
 * 攉龙 AI 权重坐标搜索 / (1+4)-ES 调优脚本
 * 在 Dev 集上搜索，然后在 Dev + Holdout + 线上双档 四重验证。
 *
 * 用法：
 *   node app/scripts/tune-huolong-weights.js [--budget N] [--deals N]
 *   npm run ai:tune
 */
const { DEFAULT_V5_WEIGHTS } = require('../games/huolong/hint-ai');
const { generateDeals, runDuplicateMatchup } = require('./benchmark-huolong-ai');

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = { budget: 80, deals: 64, trainSeed: 2000 };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--budget' && args[i + 1]) opts.budget = Math.max(10, parseInt(args[i + 1], 10));
    if (args[i] === '--deals' && args[i + 1]) opts.deals = Math.max(8, parseInt(args[i + 1], 10));
    if (args[i] === '--trainSeed' && args[i + 1]) opts.trainSeed = parseInt(args[i + 1], 10);
  }
  return opts;
}

const WEIGHT_KEYS = Object.keys(DEFAULT_V5_WEIGHTS);
const WEIGHT_BOUNDS = {
  scoreStakesChase: [1.0, 2.5],
  scoreStakesKouDi: [0.3, 1.0],
  rolloutWeightMid: [0.10, 0.50],
  rolloutWeightEnd: [0.40, 0.80],
  establishBonus6: [4, 14],
  establishBonus5: [2, 8],
  endLeadSmallBonus: [3, 12],
  ruffSavePenalty: [10, 30]
};

function clampWeight(key, val) {
  const [lo, hi] = WEIGHT_BOUNDS[key];
  return Math.max(lo, Math.min(hi, val));
}

function perturb(weights, rng, scale = 0.18) {
  const key = WEIGHT_KEYS[Math.floor(rng() * WEIGHT_KEYS.length)];
  const [lo, hi] = WEIGHT_BOUNDS[key];
  const range = hi - lo;
  const delta = (rng() - 0.5) * 2 * scale * range;
  const newVal = clampWeight(key, weights[key] + delta);
  return { ...weights, [key]: newVal };
}

function evaluate(weights, deals, hintOpts) {
  const r = runDuplicateMatchup(deals, 'v5-custom', 'v5', {
    ...hintOpts,
    weights
  });
  return r.avgDiff;
}

function createRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function main() {
  const opts = parseArgs();
  const rng = createRng(20261219);
  const trainDeals = generateDeals(opts.deals, opts.trainSeed);
  const hintOpts = { worldCount: 8, maxThinkMs: 500 };

  console.log(`\n=== 攉龙 AI 权重坐标搜索（(1+4)-ES） ===`);
  console.log(`  训练集: ${opts.deals} 副（seed offset ${opts.trainSeed}）`);
  console.log(`  搜索预算: ${opts.budget} 次评估`);
  console.log(`  权重维度: ${WEIGHT_KEYS.length}（${WEIGHT_KEYS.join(', ')}）\n`);

  let current = { ...DEFAULT_V5_WEIGHTS };
  let currentScore = 0;
  let bestWeights = { ...current };
  let bestScore = 0;
  const history = [];

  for (let iter = 0; iter < opts.budget; iter++) {
    const candidates = [];
    for (let k = 0; k < 4; k++) {
      candidates.push(perturb(current, rng));
    }
    let iterBest = current;
    let iterBestScore = currentScore;
    for (const cand of candidates) {
      const score = evaluate(cand, trainDeals, hintOpts);
      if (score > iterBestScore) {
        iterBest = cand;
        iterBestScore = score;
      }
    }
    if (iterBestScore > currentScore) {
      current = iterBest;
      currentScore = iterBestScore;
    }
    if (currentScore > bestScore) {
      bestWeights = { ...current };
      bestScore = currentScore;
    }
    history.push({ iter, bestScore: currentScore });
    if ((iter + 1) % 10 === 0 || iter === 0) {
      console.log(`  [${(iter + 1).toString().padStart(3)}] 当前最优 avgDiff: ${currentScore >= 0 ? '+' : ''}${currentScore.toFixed(3)}`);
    }
  }

  console.log(`\n--- 搜索完成，最优权重 ---`);
  for (const key of WEIGHT_KEYS) {
    const def = DEFAULT_V5_WEIGHTS[key];
    const opt = bestWeights[key];
    const delta = opt - def;
    console.log(`  ${key.padEnd(22)} ${def.toFixed(3)} → ${opt.toFixed(3)} (${delta >= 0 ? '+' : ''}${delta.toFixed(3)})`);
  }
  console.log(`  Dev 训练集 avgDiff: ${bestScore >= 0 ? '+' : ''}${bestScore.toFixed(3)}`);

  // 四重验证
  console.log(`\n--- 四重门禁验证 ---`);
  const devDeals = generateDeals(64, 0);
  const holdoutDeals = generateDeals(64, 10000);

  const dev32 = devDeals.slice(0, 32);
  const holdout32 = holdoutDeals.slice(0, 32);

  const r1 = runDuplicateMatchup(devDeals, 'v5-custom', 'v5', { worldCount: 8, maxThinkMs: 500, weights: bestWeights });
  console.log(`  1. Dev 64副:        avgDiff = ${r1.avgDiff >= 0 ? '+' : ''}${r1.avgDiff.toFixed(3)} ${r1.avgDiff > 0 ? '✅' : '❌'}`);

  const r2 = runDuplicateMatchup(holdoutDeals, 'v5-custom', 'v5', { worldCount: 8, maxThinkMs: 500, weights: bestWeights });
  console.log(`  2. Holdout 64副:    avgDiff = ${r2.avgDiff >= 0 ? '+' : ''}${r2.avgDiff.toFixed(3)} ${r2.avgDiff > 0 ? '✅' : '❌'}`);

  const r3 = runDuplicateMatchup(dev32, 'v5-custom', 'v5', { worldCount: 10, maxThinkMs: 8, weights: bestWeights });
  console.log(`  3. 机器人 8ms/10:   avgDiff = ${r3.avgDiff >= 0 ? '+' : ''}${r3.avgDiff.toFixed(3)} ${r3.avgDiff >= 0 ? '✅' : '❌'}`);

  const r4 = runDuplicateMatchup(holdout32, 'v5-custom', 'v5', { worldCount: 18, maxThinkMs: 18, weights: bestWeights });
  console.log(`  4. VIP 18ms/18:     avgDiff = ${r4.avgDiff >= 0 ? '+' : ''}${r4.avgDiff.toFixed(3)} ${r4.avgDiff >= 0 ? '✅' : '❌'}`);

  const allPass = r1.avgDiff > 0 && r2.avgDiff > 0 && r3.avgDiff >= 0 && r4.avgDiff >= 0;
  if (allPass) {
    console.log(`\n✅ 四重门禁全部通过！可将最优权重写入 v6 默认。`);
  } else {
    console.log(`\n❌ 门禁未全部通过，保留 v5 默认值。最优权重仅供后续 R3 参考。`);
  }
}

if (require.main === module) {
  main();
}

module.exports = { WEIGHT_KEYS, WEIGHT_BOUNDS, clampWeight, perturb };
