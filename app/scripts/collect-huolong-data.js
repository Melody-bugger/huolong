/**
 * 攉龙离线自我对弈数据采集（零侵入线上）
 * 利用 env.js 批量生成 (stateView, actionFeatures, terminalPayoff) 训练样本。
 * 输出 JSONL 到 logs/huolong-selfplay.jsonl（已被 .gitignore 忽略）。
 *
 * 用法：
 *   node app/scripts/collect-huolong-data.js [--deals N] [--explore E] [--start S]
 *   npm run ai:collect
 */
const fs = require('fs');
const path = require('path');
const env = require('../games/huolong/env');
const { getHintCards } = require('../games/huolong/bot');
const { isMainCard } = require('../games/huolong/rules');
const { buildPublicMemory } = require('../games/huolong/hint-ai');
const { extractStateFeatures, FEATURE_COUNT } = require('../games/huolong/value-net');

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = { deals: 400, explore: 0.08, start: 20000 };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--deals' && args[i + 1]) opts.deals = Math.max(1, parseInt(args[i + 1], 10));
    if (args[i] === '--explore' && args[i + 1]) opts.explore = Math.max(0, Math.min(1, parseFloat(args[i + 1])));
    if (args[i] === '--start' && args[i + 1]) opts.start = parseInt(args[i + 1], 10);
    if (args[i] === '--out' && args[i + 1]) opts.out = args[i + 1];
  }
  return opts;
}

function getPartnerPos(pos) {
  if (pos === 'top') return 'bottom';
  if (pos === 'bottom') return 'top';
  if (pos === 'left') return 'right';
  return 'left';
}

function extractFeatures(view, state, pos) {
  const hand = view.hand || [];
  const trumpSuit = view.trumpSuit;
  const currentLevel = view.currentLevel;

  const memory = buildPublicMemory({ hand, position: pos }, view);
  const remainingOutsideScore = memory.remainingOutsideScore || 0;

  const partnerPos = getPartnerPos(pos);
  let knownVoidOppCount = 0;
  for (const oppPos of ['top', 'left', 'bottom', 'right']) {
    if (oppPos === pos || oppPos === partnerPos) continue;
    if (memory.knownVoids[oppPos]) knownVoidOppCount += memory.knownVoids[oppPos].size;
  }

  const isBankerTeam = (pos === 'top' || pos === 'bottom') ? 1 : 0;
  const curLeader = state.currentTurnPos;
  const isNextLeaderMyTeam = (curLeader === pos || curLeader === partnerPos) ? 1 : 0;

  const feats = extractStateFeatures({
    hand,
    trumpSuit,
    currentLevel,
    isBankerTeam,
    idleScore: view.idleScore || 0,
    remainingOutsideScore,
    bottomBigJokers: view.bottomBigJokers || 0,
    knownVoidOppCount,
    isNextLeaderMyTeam
  });

  return {
    handCount: hand.length,
    idleScore: view.idleScore || 0,
    remainingOutsideScore,
    bottomBigJokers: view.bottomBigJokers || 0,
    knownVoidOppCount,
    features: Array.from(feats)
  };
}

function chooseAction(view, state, pos, exploreRate, rng) {
  if (exploreRate > 0 && rng() < exploreRate) {
    const acts = env.getLegalActions(state, pos);
    if (acts.length > 0) return acts[Math.floor(rng() * acts.length)];
  }
  const res = getHintCards({ hand: view.hand, position: pos }, view, {
    isVip: true,
    algoVersion: 'v5',
    worldCount: 8,
    maxThinkMs: 8
  });
  const acts = env.getLegalActions(state, pos);
  const match = acts.find(a => {
    const aIds = new Set(a.cardIds);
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
  let idleScoreSum = 0;
  let terminalCount = 0;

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
          isBankerTeam,
          handCount: feats.handCount,
          features: feats.features,
          target: 0
        });
      }

      const action = chooseAction(view, state, pos, opts.explore, rng);
      state = env.step(state, pos, action);
    }

    if (state.phase === 'terminal') {
      const payoff = env.getTerminalPayoff(state);
      for (const s of samples) {
        s.target = s.isBankerTeam ? payoff.bankerPayoff : payoff.idlePayoff;
        stream.write(JSON.stringify(s) + '\n');
        totalSamples++;
      }
      terminalCount++;
      idleScoreSum += payoff.finalIdleScore;
      if (payoff.bankerPayoff > 0) bankerWins++;
      else idleWins++;
    }
  }

  stream.end();
  const elapsed = Date.now() - startMs;

  console.log(`\n=== 攉龙自我对弈数据采集完成 ===`);
  console.log(`  对局数: ${opts.deals}（终局 ${terminalCount}）`);
  console.log(`  总样本数: ${totalSamples}（仅采样 handCount 2~36）`);
  console.log(`  特征维度: ${FEATURE_COUNT}`);
  console.log(`  耗时: ${elapsed}ms`);
  console.log(`  庄家胜率: ${(bankerWins / Math.max(1, terminalCount) * 100).toFixed(1)}%`);
  console.log(`  闲家胜率: ${(idleWins / Math.max(1, terminalCount) * 100).toFixed(1)}%`);
  console.log(`  平均 finalIdleScore: ${(idleScoreSum / Math.max(1, terminalCount)).toFixed(1)}`);
  console.log(`  输出文件: ${outPath}`);
}

if (require.main === module) {
  main();
}

module.exports = { extractFeatures, FEATURE_COUNT };
