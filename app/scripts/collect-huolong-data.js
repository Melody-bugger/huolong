/**
 * 攉龙离线自我对弈数据采集（零侵入线上，仅独立 CLI）
 * Stage 91：强 AI 自博弈（贝叶斯信念 + PIMC/中局 PIMC + 战术全开）采集 24 维零透视特征样本。
 * 标签 y∈[-1,1]：按 settlement.js 口径的该阵营分数变化 / 100（阶梯级差 + 净分，正利好当前阵营）。
 * 输出 JSONL 到 logs/huolong-selfplay.jsonl（已被 .gitignore 忽略）。
 *
 * 用法：
 *   node app/scripts/collect-huolong-data.js [--deals N] [--explore E] [--start S] [--thinkMs T] [--worlds W]
 *   npm run ai:collect
 */
const fs = require('fs');
const path = require('path');
const env = require('../games/huolong/env');
const { getHintCards } = require('../games/huolong/bot');
const { buildPublicMemory } = require('../games/huolong/hint-ai');
const valueNet = require('../games/huolong/value-net');
const { FEATURE_COUNT, extractStateFeatures, buildFeatureContext } = valueNet;

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = { deals: 400, explore: 0.08, start: 20000, thinkMs: 18, worlds: 8 };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--deals' && args[i + 1]) opts.deals = Math.max(1, parseInt(args[i + 1], 10));
    if (args[i] === '--explore' && args[i + 1]) opts.explore = Math.max(0, Math.min(1, parseFloat(args[i + 1])));
    if (args[i] === '--start' && args[i + 1]) opts.start = parseInt(args[i + 1], 10);
    if (args[i] === '--out' && args[i + 1]) opts.out = args[i + 1];
    if (args[i] === '--thinkMs' && args[i + 1]) opts.thinkMs = Math.max(1, parseInt(args[i + 1], 10));
    if (args[i] === '--worlds' && args[i + 1]) opts.worlds = Math.max(1, parseInt(args[i + 1], 10));
  }
  return opts;
}

/**
 * settlement.js endGame 口径的该阵营收益（分数变化 / 100 ∈ [-1, 1]，正利好当前阵营）。
 * 阶梯级差：闲家/庄家胜且抠底/未抠底 → levelUp = bottomBigJokers>0 ? bj*3 : 1 → ±levelUp*10；
 * 打通（idle 0 分 / idle>=300 / 3 大王抠底）→ ±100。
 */
function computeSettlementLabel(finalIdleScore, kouDi, bottomBigJokers, isBankerTeam) {
  const bj = Math.max(0, Number(bottomBigJokers) || 0);
  const idleScore = Number(finalIdleScore) || 0;
  let idleDelta;
  if (idleScore === 0 || (!kouDi && bj === 3 && idleScore < 120)) {
    idleDelta = -100;
  } else if (idleScore >= 300 || (kouDi && bj === 3 && idleScore >= 120)) {
    idleDelta = 100;
  } else if (idleScore >= 120 && kouDi) {
    idleDelta = (bj > 0 ? bj * 3 : 1) * 10;
  } else if (idleScore < 120 && !kouDi) {
    idleDelta = -(bj > 0 ? bj * 3 : 1) * 10;
  } else {
    idleDelta = 0;
  }
  const mine = isBankerTeam ? -idleDelta : idleDelta;
  return Math.max(-1, Math.min(1, mine / 100));
}

function extractFeatures(view, state, pos, opts = {}) {
  const hand = view.hand || [];
  const memory = buildPublicMemory({ hand, position: pos }, view);
  const remainingOutsideScore = memory.remainingOutsideScore || 0;
  const ctx = buildFeatureContext(view, {
    remainingOutsideScore,
    currentTurnPos: state && state.currentTurnPos ? state.currentTurnPos : view.currentTurnPos
  });
  const feats = extractStateFeatures(ctx);
  let knownVoidOppCount = 0;
  for (const oppPos of ['top', 'left', 'bottom', 'right']) {
    if (oppPos === pos || oppPos === (pos === 'top' ? 'bottom' : pos === 'bottom' ? 'top' : pos === 'left' ? 'right' : 'left')) continue;
    if (memory.knownVoids[oppPos]) knownVoidOppCount += memory.knownVoids[oppPos].size;
  }
  void opts;
  return {
    handCount: hand.length,
    idleScore: view.idleScore || 0,
    remainingOutsideScore,
    bottomBigJokers: view.bottomBigJokers || 0,
    knownVoidOppCount,
    features: Array.from(feats)
  };
}

function chooseAction(view, state, pos, exploreRate, rng, opts = {}) {
  const acts = env.getLegalActions(state, pos);
  if (exploreRate > 0 && rng() < exploreRate) {
    if (acts.length > 0) return acts[Math.floor(rng() * acts.length)];
  }
  const res = getHintCards({ hand: view.hand, position: pos }, view, {
    isVip: true,
    algoVersion: 'v5',
    worldCount: opts.worlds || 8,
    maxThinkMs: opts.thinkMs || 18
  });
  const match = acts.find(a => {
    const rIds = new Set(res.cardIds);
    return a.cardIds.length === res.cardIds.length && a.cardIds.every(id => rIds.has(id));
  });
  return match || acts[0];
}

function createSimpleRng(seed) {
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
  const logDir = path.join(__dirname, '..', '..', 'logs');
  if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
  const outPath = opts.out || path.join(logDir, 'huolong-selfplay.jsonl');
  const stream = fs.createWriteStream(outPath, { flags: 'w' });

  const startMs = Date.now();
  let totalSamples = 0;
  let bankerWins = 0;
  let idleWins = 0;
  let drawGames = 0;
  let idleScoreSum = 0;
  let terminalCount = 0;
  const suitCoverage = { spade: 0, heart: 0, diamond: 0, club: 0 };
  const levelCoverage = {};
  const labelBuckets = { '[-1,-0.5)': 0, '[-0.5,0)': 0, '0': 0, '(0,0.5)': 0, '[0.5,1]': 0 };

  for (let d = 0; d < opts.deals; d++) {
    const seed = opts.start + d;
    const rng = createSimpleRng(20261219 + seed * 7919);
    let state = env.reset(seed);

    const samples = [];

    while (state.phase === 'playing') {
      const pos = state.currentTurnPos;
      const view = env.getView(state, pos);
      const handCount = (view.hand || []).length;

      if (handCount >= 2 && handCount <= 36) {
        const feats = extractFeatures(view, state, pos);
        const isBankerTeam = (pos === 'top' || pos === 'bottom') ? 1 : 0;

        samples.push({
          seed,
          trickIndex: state.trickIndex,
          position: pos,
          trumpSuit: state.trumpSuit,
          currentLevel: state.currentLevel,
          isBankerTeam,
          handCount: feats.handCount,
          features: feats.features,
          target: 0
        });
      }

      const action = chooseAction(view, state, pos, opts.explore, rng, opts);
      state = env.step(state, pos, action);
    }

    if (state.phase === 'terminal') {
      const payoff = env.getTerminalPayoff(state);
      const labelIdle = computeSettlementLabel(state.finalIdleScore, state.kouDi, state.bottomBigJokers, false);
      const labelBanker = computeSettlementLabel(state.finalIdleScore, state.kouDi, state.bottomBigJokers, true);
      for (const s of samples) {
        s.target = s.isBankerTeam ? labelBanker : labelIdle;
        if (s.target <= -0.5) labelBuckets['[-1,-0.5)']++;
        else if (s.target < 0) labelBuckets['[-0.5,0)']++;
        else if (s.target === 0) labelBuckets['0']++;
        else if (s.target < 0.5) labelBuckets['(0,0.5)']++;
        else labelBuckets['[0.5,1]']++;
        stream.write(JSON.stringify(s) + '\n');
        totalSamples++;
      }
      terminalCount++;
      idleScoreSum += payoff.finalIdleScore;
      if (labelBanker > 0.001) bankerWins++;
      else if (labelBanker < -0.001) idleWins++;
      else drawGames++;
      if (suitCoverage[state.trumpSuit] !== undefined) suitCoverage[state.trumpSuit]++;
      levelCoverage[state.currentLevel] = (levelCoverage[state.currentLevel] || 0) + 1;
    }
    if ((d + 1) % 25 === 0 || d + 1 === opts.deals) {
      console.log(`  [progress] deals=${d + 1}/${opts.deals} samples=${totalSamples} elapsed=${((Date.now() - startMs) / 1000).toFixed(1)}s`);
    }
  }

  stream.end();
  const elapsed = Date.now() - startMs;

  console.log(`\n=== 攉龙自我对弈数据采集完成（Stage 91 强 AI 24 维） ===`);
  console.log(`  对局数: ${opts.deals}（终局 ${terminalCount}）`);
  console.log(`  总样本数: ${totalSamples}（仅采样 handCount 2~36）`);
  console.log(`  特征维度: ${FEATURE_COUNT}`);
  console.log(`  耗时: ${elapsed}ms（${(elapsed / Math.max(1, terminalCount)).toFixed(0)}ms/局）`);
  console.log(`  庄家胜率: ${(bankerWins / Math.max(1, terminalCount) * 100).toFixed(1)}% | 闲家胜率: ${(idleWins / Math.max(1, terminalCount) * 100).toFixed(1)}% | 打平(换庄不升级): ${(drawGames / Math.max(1, terminalCount) * 100).toFixed(1)}%`);
  console.log(`  平均 finalIdleScore: ${(idleScoreSum / Math.max(1, terminalCount)).toFixed(1)}`);
  console.log(`  主花色覆盖: ${JSON.stringify(suitCoverage)} | 级牌覆盖: ${JSON.stringify(levelCoverage)}`);
  console.log(`  标签分布: ${JSON.stringify(labelBuckets)}`);
  console.log(`  输出文件: ${outPath}`);
}

if (require.main === module) {
  main();
}

module.exports = { extractFeatures, computeSettlementLabel, FEATURE_COUNT };
