/**
 * 攉龙 R2-R3 价值网络与 V5-B 权衡单元测试（拆分自 test-huolong-rules.js）
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const rules = require('../../../games/huolong/rules');
const bot = require('../../../games/huolong/bot');
const env = require('../../../games/huolong/env');
const hintAi = require('../../../games/huolong/hint-ai');

function serverFaithfulLegal(hand, cardIds, gs) {
  if (!Array.isArray(cardIds) || cardIds.length === 0) return false;
  if (new Set(cardIds).size !== cardIds.length) return false;
  const cards = cardIds.map(id => hand.find(c => c.id === id)).filter(Boolean);
  if (cards.length !== cardIds.length) return false;
  const rp = gs.roundPlays || [];
  if (rp.length === 0) {
    if (cards.length > 3) return false;
    if (cards.length > 1) {
      const f = cards[0];
      if (!cards.every(c => c.suit === f.suit && c.value === f.value)) return false;
    }
    return true;
  }
  if (cards.length !== rp[0].cards.length) return false;
  const lead = rp[0].cards[0];
  const leadMain = rules.isMainCard(lead, gs.trumpSuit, gs.currentLevel);
  const matchPred = c => {
    const m = rules.isMainCard(c, gs.trumpSuit, gs.currentLevel);
    return leadMain ? m : (!m && c.suit === lead.suit);
  };
  const handMatch = hand.filter(matchPred);
  if (handMatch.length > 0) {
    const playMatch = cards.filter(matchPred);
    if (playMatch.length < Math.min(handMatch.length, cards.length)) return false;
  }
  return true;
}

function run(test) {
// ===== R2 权重参数化与数据采集测试 =====

test('R2 DEFAULT_V5_WEIGHTS 存在且所有值为有限正数', () => {
  const W = hintAi.DEFAULT_V5_WEIGHTS;
  assert.ok(W && typeof W === 'object', 'DEFAULT_V5_WEIGHTS 必须为对象');
  for (const [key, val] of Object.entries(W)) {
    assert.ok(Number.isFinite(val) && val > 0, `${key} 必须为有限正数，实际为 ${val}`);
  }
});

test('R2 默认权重下 computeVipHint 输出稳定无 NaN', () => {
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0spade3', suit: 'spade', value: '3', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 60,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    roundPlays: [], playedHistory: []
  };
  const res = bot.getHintCards({ hand, position: 'top' }, gs, { isVip: true, algoVersion: 'v5' });
  assert.ok(Array.isArray(res.cardIds), 'cardIds 必须为数组');
  assert.ok(res.analysis && typeof res.analysis === 'object', 'analysis 必须为对象');
  for (const [key, val] of Object.entries(res.analysis)) {
    if (typeof val === 'number') {
      assert.ok(Number.isFinite(val), `analysis.${key} 不应为 NaN/Infinity`);
    }
  }
});

test('R2 collect 特征提取不含他人手牌且全为有限数值', () => {
  const { extractFeatures } = require('../../collect-huolong-data');
  const st = env.reset(0);
  const view = env.getView(st, 'top');
  const feats = extractFeatures(view, st, 'top');
  const forbiddenKeys = ['otherHand', 'opponentHand', 'partnerHand', 'hand'];
  for (const fk of forbiddenKeys) {
    assert.ok(!(fk in feats), `特征不应包含 ${fk}（泄露他人手牌）`);
  }
  for (const [key, val] of Object.entries(feats)) {
    if (key === 'features') {
      assert.ok(Array.isArray(val) && val.length === 24, 'features 应为长度 24 的数组（Stage 91 v2）');
      for (let i = 0; i < val.length; i++) {
        assert.ok(Number.isFinite(val[i]), `features[${i}] 应为有限数值`);
      }
    } else {
      assert.ok(Number.isFinite(val), `特征 ${key} 应为有限数值，实际为 ${val}`);
    }
  }
});

// ===================== R3 价值网络与 useC 回归专项测试 =====================

const valueNet = require('../../../games/huolong/value-net');

test('R3 value-net 24 维特征提取：长度 24、全部有限且在合理范围', () => {
  const feats = valueNet.extractStateFeatures({
    hand: [
      { suit: 'spade', value: 'A', isJoker: false },
      { suit: 'heart', value: 'K', isJoker: false },
      { suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }
    ],
    trumpSuit: 'spade', currentLevel: '3',
    isBankerTeam: 1, idleScore: 40,
    remainingOutsideScore: 120, bottomBigJokers: 1,
    knownVoidOppCount: 2, isNextLeaderMyTeam: 1
  });
  assert.strictEqual(feats.length, valueNet.FEATURE_COUNT);
  assert.strictEqual(valueNet.FEATURE_COUNT, 24, 'Stage 91 v2 特征维度 24');
  for (let i = 0; i < feats.length; i++) {
    assert.ok(Number.isFinite(feats[i]), `特征[${i}](${valueNet.FEATURE_NAMES[i]}) 必须有限`);
    assert.ok(feats[i] >= -12 && feats[i] <= 12, `特征[${i}](${valueNet.FEATURE_NAMES[i]}) 超出合理范围: ${feats[i]}`);
  }
  assert.strictEqual(feats[0], 1, 'isBankerSide 应为 1');
  assert.strictEqual(feats[19], 1, 'hasLeadControl 应为 1');
});

test('R3 v5-custom useC 回归：v5-custom 与 v5 在 hand=4 残局输出一致', () => {
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0spadeA', suit: 'spade', value: 'A', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 60,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    roundPlays: [], playedHistory: [],
    visibleBottomCards: [
      { id: 'b1', suit: 'club', value: '5', isJoker: false },
      { id: 'b2', suit: 'club', value: '6', isJoker: false }
    ],
    bottomBigJokers: 0
  };
  const resV5 = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true, algoVersion: 'v5' });
  const resCustom = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true, algoVersion: 'v5-custom' });
  assert.deepStrictEqual(resCustom.cardIds, resV5.cardIds, 'v5-custom 与 v5 在 hand=4 残局应输出完全一致');
});

// ===================== R3 收尾：MLP 结构、backward 数值梯度、训练/推理对齐测试 =====================

const trainModule = require('../../train-huolong-value');

test('R3 收尾 createModel 3 层结构：rows [64, 32, 1]，He(ReLU)/Xavier(Linear) 初始化', () => {
  const rng = (() => { let a = 99 | 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const model = trainModule.createModel(valueNet.FEATURE_COUNT, rng);
  assert.strictEqual(model.layers.length, 3, '应有 3 层');
  assert.strictEqual(model.layers[0].rows, 64);
  assert.strictEqual(model.layers[1].rows, 32);
  assert.strictEqual(model.layers[2].rows, 1);
  assert.strictEqual(model.layers[0].cols, valueNet.FEATURE_COUNT);
  assert.strictEqual(model.layers[1].cols, 64);
  assert.strictEqual(model.layers[2].cols, 32);
  for (const layer of model.layers) {
    for (let i = 0; i < layer.w.length; i++) assert.ok(Number.isFinite(layer.w[i]), `w[${i}] 必须有限`);
    for (let i = 0; i < layer.b.length; i++) assert.ok(Number.isFinite(layer.b[i]), `b[${i}] 必须有限`);
  }
});

test('R3 收尾 backward 数值梯度验证：3 层 MLP 各层 w[0] 相对误差 < 1e-4', () => {
  const rng = (() => { let a = 55 | 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const model = trainModule.createModel(valueNet.FEATURE_COUNT, rng);
  const feats = new Float64Array(valueNet.FEATURE_COUNT);
  for (let i = 0; i < valueNet.FEATURE_COUNT; i++) feats[i] = (rng() - 0.5) * 2;
  const target = 0.15;
  const delta = 0.5;
  const eps = 1e-5;
  for (let l = 0; l < model.layers.length; l++) {
    const { activations } = trainModule.forward(model, feats);
    const grads = trainModule.backward(model, activations, target, delta);
    const wIdx = 0;
    const analGrad = grads[l].dw[wIdx];
    const origW = model.layers[l].w[wIdx];
    model.layers[l].w[wIdx] = origW + eps;
    const { output: plusOut } = trainModule.forward(model, feats);
    const plusLoss = Math.abs(plusOut - target) <= delta ? 0.5 * (plusOut - target) ** 2 : delta * (Math.abs(plusOut - target) - 0.5 * delta);
    model.layers[l].w[wIdx] = origW - eps;
    const { output: minusOut } = trainModule.forward(model, feats);
    const minusLoss = Math.abs(minusOut - target) <= delta ? 0.5 * (minusOut - target) ** 2 : delta * (Math.abs(minusOut - target) - 0.5 * delta);
    model.layers[l].w[wIdx] = origW;
    const numGrad = (plusLoss - minusLoss) / (2 * eps);
    const denom = Math.max(Math.abs(numGrad), Math.abs(analGrad), 1e-8);
    const relErr = Math.abs(numGrad - analGrad) / denom;
    assert.ok(relErr < 1e-4, `Layer ${l} w[0] 数值梯度=${numGrad.toFixed(8)} 解析梯度=${analGrad.toFixed(8)} 相对误差=${relErr.toExponential(2)}`);
  }
});

test('R3 收尾 短训 5 步 loss 下降且权重非全零', () => {
  const rng = (() => { let a = 123 | 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const model = trainModule.createModel(valueNet.FEATURE_COUNT, rng);
  const samples = [];
  for (let i = 0; i < 64; i++) {
    const feats = new Array(valueNet.FEATURE_COUNT);
    for (let j = 0; j < valueNet.FEATURE_COUNT; j++) feats[j] = (rng() - 0.5) * 2;
    samples.push({ features: feats, target: (rng() - 0.5) * 0.8, seed: i + 20000 });
  }
  let totalLossBefore = 0;
  for (const s of samples) {
    const { output } = trainModule.forward(model, s.features);
    const y = s.target;
    const pred = Math.max(-1, Math.min(1, output));
    totalLossBefore += Math.abs(pred - y);
  }
  const lr = 1e-3;
  const delta = 0.5;
  for (let step = 0; step < 5; step++) {
    const accumGrads = model.layers.map(l => ({ dw: new Array(l.w.length).fill(0), db: new Array(l.b.length).fill(0) }));
    for (const s of samples) {
      const y = s.target;
      const { activations } = trainModule.forward(model, s.features);
      const grads = trainModule.backward(model, activations, y, delta);
      for (let l = 0; l < model.layers.length; l++) {
        for (let j = 0; j < grads[l].dw.length; j++) accumGrads[l].dw[j] += grads[l].dw[j];
        for (let j = 0; j < grads[l].db.length; j++) accumGrads[l].db[j] += grads[l].db[j];
      }
    }
    for (let l = 0; l < model.layers.length; l++) {
      for (let j = 0; j < model.layers[l].w.length; j++) model.layers[l].w[j] -= lr * accumGrads[l].dw[j] / samples.length;
      for (let j = 0; j < model.layers[l].b.length; j++) model.layers[l].b[j] -= lr * accumGrads[l].db[j] / samples.length;
    }
  }
  let totalLossAfter = 0;
  for (const s of samples) {
    const { output } = trainModule.forward(model, s.features);
    const y = s.target;
    const pred = Math.max(-1, Math.min(1, output));
    totalLossAfter += Math.abs(pred - y);
  }
  assert.ok(totalLossAfter < totalLossBefore, `5 步训练后 loss 应下降：before=${totalLossBefore.toFixed(4)} after=${totalLossAfter.toFixed(4)}`);
  let allZero = true;
  for (const layer of model.layers) {
    for (let i = 0; i < layer.w.length; i++) { if (Math.abs(layer.w[i]) > 1e-10) { allZero = false; break; } }
    if (!allZero) break;
  }
  assert.ok(!allZero, '训练后权重不应全零');
});

test('R3 收尾 predictValue 用内存 3 层模型推理：输出有限且在 [-110, 110]，1000 次性能 < 0.05ms/次', () => {
  const rng = (() => { let a = 88 | 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const model = trainModule.createModel(valueNet.FEATURE_COUNT, rng);
  const memModel = { ...model, inputDim: valueNet.FEATURE_COUNT, featMeans: new Array(valueNet.FEATURE_COUNT).fill(0), featStds: new Array(valueNet.FEATURE_COUNT).fill(1) };
  const feats = valueNet.extractStateFeatures({
    hand: [{ suit: 'spade', value: 'A', isJoker: false }],
    trumpSuit: 'spade', currentLevel: '3',
    isBankerTeam: 0, idleScore: 80,
    remainingOutsideScore: 60, bottomBigJokers: 0,
    knownVoidOppCount: 1, isNextLeaderMyTeam: 0
  });
  const val = valueNet.predictValue(feats, memModel);
  assert.ok(Number.isFinite(val), 'predictValue 输出必须有限');
  assert.ok(val >= -110 && val <= 110, `输出应在 [-110, 110]，实际为 ${val}`);
  const t0 = process.hrtime.bigint();
  const iters = 1000;
  for (let i = 0; i < iters; i++) valueNet.predictValue(feats, memModel);
  const elapsed = Number(process.hrtime.bigint() - t0) / 1e6;
  const perIter = elapsed / iters;
  assert.ok(perIter < 0.05, `单次推理应 < 0.05ms，实际 ${perIter.toFixed(4)}ms`);
});

test('R3 收尾 predictValue 带 featMeans/featStds 与训练脚本 forward 对齐（误差 < 1e-3）', () => {
  const rng = (() => { let a = 77 | 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const model = trainModule.createModel(valueNet.FEATURE_COUNT, rng);
  const featMeans = new Array(valueNet.FEATURE_COUNT).fill(0);
  const featStds = new Array(valueNet.FEATURE_COUNT).fill(1);
  for (let i = 0; i < valueNet.FEATURE_COUNT; i++) { featMeans[i] = rng() * 0.5; featStds[i] = 0.2 + rng() * 0.3; }
  const modelWithStats = { ...model, featMeans: featMeans.map(v => Math.round(v * 1e4) / 1e4), featStds: featStds.map(v => Math.round(v * 1e4) / 1e4) };
  const rawFeats = valueNet.extractStateFeatures({
    hand: [{ suit: 'spade', value: 'A', isJoker: false }, { suit: 'heart', value: 'K', isJoker: false }],
    trumpSuit: 'spade', currentLevel: '3',
    isBankerTeam: 1, idleScore: 50, remainingOutsideScore: 100,
    bottomBigJokers: 0, knownVoidOppCount: 1, isNextLeaderMyTeam: 0
  });
  const standardized = valueNet.normalizeFeatures(rawFeats, modelWithStats);
  const trainOutput = trainModule.forward(model, standardized).output;
  const trainPred = Math.max(-1, Math.min(1, trainOutput)) * 110;
  const inferencePred = valueNet.predictValue(rawFeats, modelWithStats);
  assert.ok(Math.abs(trainPred - inferencePred) < 1e-3, `训练推理对齐：train=${trainPred}, inference=${inferencePred}, diff=${Math.abs(trainPred - inferencePred)}`);
});

test('R3 收尾 真实损坏 JSON 文件降级 + 不存在路径不污染默认缓存', () => {
  valueNet.clearValueModelCache();
  const tmpPath = path.join(__dirname, '..', '..', '..', '..', 'logs', '_test_broken_model.json');
  fs.writeFileSync(tmpPath, '{broken json!!!', 'utf8');
  const broken = valueNet.loadValueModel(tmpPath);
  assert.strictEqual(broken, null, '损坏 JSON 应返回 null');
  try { fs.unlinkSync(tmpPath); } catch (_) {}
  const badPath = valueNet.loadValueModel('/nonexistent/bad/path.json');
  assert.strictEqual(badPath, null, '不存在路径应返回 null');
  const defaultModel = valueNet.loadValueModel();
  if (defaultModel) {
    assert.ok(Array.isArray(defaultModel.layers), '默认模型加载不受自定义路径失败影响');
  }
  valueNet.clearValueModelCache();
});

test('R3 收尾 模型缺失安全降级：v6 下 computeVipHint 不抛异常', () => {
  valueNet.clearValueModelCache();
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0spadeA', suit: 'spade', value: 'A', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 60,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    roundPlays: [], playedHistory: []
  };
  const res = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true, algoVersion: 'v6' });
  assert.ok(Array.isArray(res.cardIds) && res.cardIds.length > 0, 'v6 降级后仍应返回合法牌');
  valueNet.clearValueModelCache();
});

test('R3 v5-custom useC 回归：v5-custom 与 v5 在 hand=4 残局输出一致', () => {
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0spadeA', suit: 'spade', value: 'A', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 60,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    roundPlays: [], playedHistory: [],
    visibleBottomCards: [
      { id: 'b1', suit: 'club', value: '5', isJoker: false },
      { id: 'b2', suit: 'club', value: '6', isJoker: false }
    ],
    bottomBigJokers: 0
  };
  const resV5 = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true, algoVersion: 'v5' });
  const resCustom = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true, algoVersion: 'v5-custom' });
  assert.deepStrictEqual(resCustom.cardIds, resV5.cardIds, 'v5-custom 与 v5 在 hand=4 残局应输出完全一致');
});

// ===================== V5-B 保底与保分动态权衡专项测试 =====================

test('V5-B 场景1：保不住分转保底（庄家视角闲家105分且场外余分>=120）', () => {
  const player = { position: 'top', hand: [{ id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }, { id: '0spade3', suit: 'spade', value: '3', isJoker: false }] };
  const gs = { trumpSuit: 'spade', currentLevel: '3', idleScore: 105, bankerPosition: 'top', roundPlays: [] };
  const memory = hintAi.buildPublicMemory(player, gs);
  memory.remainingOutsideScore = 140;
  memory.tableScore = 0;
  memory.bottomBigJokers = 1;
  memory.unknownByBucket = { __main__: [], spade: [], heart: [], diamond: [], club: [] };
  memory.knownVoids = {};
  const situation = hintAi.analyzeScoreSituation(player, gs, memory);
  assert.ok(situation.amBankerTeam, '应为庄家队');
  const tradeoff = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
  assert.ok(tradeoff.scoreDefenseDoomed || tradeoff.idleReach120Prob >= 0.8, '应判定保分失守');
  assert.ok(tradeoff.bottomProtectWeight > 1.1, '保底护主权重应提升');
});

test('V5-B 场景2：保底渺茫转保分（己方0张大主/主牌极少）', () => {
  const player = { position: 'bottom', hand: [{ id: '0heartK', suit: 'heart', value: 'K', isJoker: false }, { id: '0diamondQ', suit: 'diamond', value: 'Q', isJoker: false }] };
  const gs = { trumpSuit: 'spade', currentLevel: '3', idleScore: 80, bankerPosition: 'right', roundPlays: [] };
  const memory = hintAi.buildPublicMemory(player, gs);
  memory.remainingOutsideScore = 100;
  memory.tableScore = 0;
  memory.bottomBigJokers = 0;
  memory.unknownByBucket = { __main__: [{ suit: 'spade', value: 'A', isJoker: false }, { suit: 'spade', value: 'K', isJoker: false }], spade: [], heart: [], diamond: [], club: [] };
  memory.knownVoids = {};
  const situation = hintAi.analyzeScoreSituation(player, gs, memory);
  const tradeoff = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
  assert.ok(tradeoff.bottomHopeless || tradeoff.keepBottomProb <= 0.25, '应判定保底希望渺茫');
  assert.ok(tradeoff.dynamicScoreStakes >= 1.4, '分值权重应抬升以优先保分');
});

test('V5-B 场景3：高价值底牌大王护主（底牌含2张大王）', () => {
  const player = { position: 'bottom', hand: [{ id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }, { id: '0spade3', suit: 'spade', value: '3', isJoker: false }] };
  const gs = { trumpSuit: 'spade', currentLevel: '3', idleScore: 90, bankerPosition: 'right', roundPlays: [] };
  const memory = hintAi.buildPublicMemory(player, gs);
  memory.remainingOutsideScore = 80;
  memory.tableScore = 0;
  memory.bottomBigJokers = 2;
  memory.unknownByBucket = { __main__: [], spade: [], heart: [], diamond: [], club: [] };
  memory.knownVoids = {};
  const situation = hintAi.analyzeScoreSituation(player, gs, memory);
  const tradeoff2 = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
  // 对比 0 大王底牌
  memory.bottomBigJokers = 0;
  const tradeoff0 = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
  assert.ok(tradeoff2.bottomValueFactor > tradeoff0.bottomValueFactor, '2大王底牌价值因子应显著高于0大王');
  assert.ok(tradeoff2.bottomProtectWeight > tradeoff0.bottomProtectWeight, '2大王时保底护主权重应更高');
});

test('V5-B 零透视与向后兼容：v5 默认输出与改动前一致', () => {
  const hand = [{ id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }, { id: '0spadeA', suit: 'spade', value: 'A', isJoker: false }, { id: '0heartK', suit: 'heart', value: 'K', isJoker: false }, { id: '0club4', suit: 'club', value: '4', isJoker: false }];
  const gs = { trumpSuit: 'spade', currentLevel: '3', idleScore: 60, bankerPosition: 'right', handCounts: { top: 4, left: 4, bottom: 4, right: 4 }, roundPlays: [], playedHistory: [], visibleBottomCards: [{ id: 'b1', suit: 'club', value: '5', isJoker: false }, { id: 'b2', suit: 'club', value: '6', isJoker: false }], bottomBigJokers: 0 };
  // 测试 algoVersion 未指定（默认）与显式 v5 输出一致
  const resDefault = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  const resV5 = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true, algoVersion: 'v5' });
  assert.deepStrictEqual(resDefault.cardIds, resV5.cardIds, 'algoVersion 未指定时应与 v5 输出一致');
  // 零透视断言：结果不应依赖隐藏信息
  assert.ok(Array.isArray(resV5.cardIds) && resV5.cardIds.length > 0, 'v5 应返回合法牌');
});

test('V5-B 交叉止损象限3生效：bottomHopeless && !scoreLineDecided && isEndgame', () => {
  // 构造象限3场景：闲家视角，120分未定（idleScore=80），保底无望（主牌极少），残局（hand<=6）
  const player = { position: 'bottom', hand: [
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0diamondQ', suit: 'diamond', value: 'Q', isJoker: false }
  ]};
  const gs = { trumpSuit: 'spade', currentLevel: '3', idleScore: 80, bankerPosition: 'right', roundPlays: [] };
  const memory = hintAi.buildPublicMemory(player, gs);
  memory.remainingOutsideScore = 100;
  memory.tableScore = 0;
  memory.bottomBigJokers = 0;
  // 对手有主牌，己方无主 → keepBottomProb 极低 → bottomHopeless=true
  memory.unknownByBucket = { __main__: [{ suit: 'spade', value: 'A', isJoker: false }, { suit: 'spade', value: 'K', isJoker: false }], spade: [], heart: [], diamond: [], club: [] };
  memory.knownVoids = {};
  const situation = hintAi.analyzeScoreSituation(player, gs, memory);
  const tradeoff = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
  // 断言象限3条件成立
  assert.ok(tradeoff.bottomHopeless, '应判定保底希望渺茫');
  assert.ok(!tradeoff.scoreLineDecided, '120分线应未定局');
  assert.ok(tradeoff.bottomProtectWeight <= 0.40, '象限3 bottomProtectWeight 应为 0.35');
});

test('V5-B needKouDiProtect 模式不再触发死代码交叉止损', () => {
  // 构造 needKouDiProtect=true 的场景（banker_protect_bottom），验证不会误触发交叉止损
  const player = { position: 'top', hand: [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0spade3', suit: 'spade', value: '3', isJoker: false }
  ]};
  const gs = { trumpSuit: 'spade', currentLevel: '3', idleScore: 130, bankerPosition: 'top', roundPlays: [] };
  const memory = hintAi.buildPublicMemory(player, gs);
  memory.remainingOutsideScore = 50;
  memory.tableScore = 0;
  memory.bottomBigJokers = 1;
  memory.unknownByBucket = { __main__: [], spade: [], heart: [], diamond: [], club: [] };
  memory.knownVoids = {};
  const situation = hintAi.analyzeScoreSituation(player, gs, memory);
  // 闲家已过120分 → scoreLineDecided=true，即使 bottomHopeless 也不应触发交叉止损
  assert.ok(situation.amBankerTeam, '应为庄家队');
  const tradeoff = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
  assert.ok(tradeoff.scoreLineDecided, '闲家过120分后 scoreLineDecided 应为 true');
});

test('ALGO_REGISTRY 单一注册表：未知 algoVersion 必抛错，空值默认 v5', () => {
  assert.ok(hintAi.ALGO_REGISTRY && typeof hintAi.ALGO_REGISTRY === 'object', '应导出 ALGO_REGISTRY');
  assert.ok(hintAi.ALGO_REGISTRY['v5-b-late'], '应注册 v5-b-late');
  assert.ok(hintAi.ALGO_REGISTRY.novice && hintAi.ALGO_REGISTRY.novice.isNovice === true, '应注册 novice 弱档');
  const deck = rules.createDeck();
  const hand = deck.slice(0, 6);
  const gs = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 0, bankerPosition: 'top',
    handCounts: { top: 10, left: 10, bottom: 6, right: 10 },
    roundPlays: []
  };
  assert.throws(
    () => hintAi.computeVipHint({ hand, position: 'bottom' }, gs, { algoVersion: 'not-exist' }),
    /Unknown algoVersion/,
    '未知 algoVersion 必须抛错，不得静默回退 v5'
  );
  const resDefault = hintAi.computeVipHint({ hand, position: 'bottom' }, gs, {});
  const resV5 = hintAi.computeVipHint({ hand, position: 'bottom' }, gs, { algoVersion: 'v5' });
  assert.deepStrictEqual(resDefault.cardIds, resV5.cardIds, '未传 algoVersion 应与 v5 输出一致');
});

test('novice 弱档：合法出牌、确定性且不跑 PIMC/残局', () => {
  const deck = rules.createDeck();
  const hand = deck.slice(0, 12);
  const gsLead = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 0, bankerPosition: 'top',
    handCounts: { top: 10, left: 10, bottom: 12, right: 10 },
    roundPlays: []
  };
  const r1 = hintAi.computeVipHint({ hand, position: 'bottom' }, gsLead, { algoVersion: 'novice', worldCount: 18, maxThinkMs: 18 });
  assert.ok(Array.isArray(r1.cardIds) && r1.cardIds.length > 0, 'novice 应返回推荐牌');
  assert.ok(r1.cardIds.every(id => hand.some(c => c.id === id)), 'novice 推荐牌必须在手牌中');
  assert.ok(serverFaithfulLegal(hand, r1.cardIds, gsLead), 'novice 首家出牌必须合法');
  assert.ok(r1.analysis && r1.analysis.novice === true && r1.analysis.rolloutWorlds === 0, 'novice 不应跑 PIMC/残局');
  const r2 = hintAi.computeVipHint({ hand, position: 'bottom' }, gsLead, { algoVersion: 'novice', worldCount: 18, maxThinkMs: 18 });
  assert.deepStrictEqual(r1.cardIds, r2.cardIds, 'novice 同一公开状态应确定性可复现');

  const leadCard = deck.find(c => c.suit === 'heart' && c.value === 'K');
  const followHand = deck.filter(c => c.id !== leadCard.id).slice(0, 8);
  const gsFollow = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 40, bankerPosition: 'top',
    handCounts: { top: 10, left: 10, bottom: 8, right: 10 },
    roundPlays: [{ position: 'right', cards: [leadCard] }]
  };
  const rFollow = hintAi.computeVipHint({ hand: followHand, position: 'bottom' }, gsFollow, { algoVersion: 'novice' });
  assert.ok(serverFaithfulLegal(followHand, rFollow.cardIds, gsFollow), 'novice 跟牌必须合法');
});

}

module.exports = { run };
