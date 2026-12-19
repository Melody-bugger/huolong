/**
 * 攉龙轻量价值网络（Value Net）—— 零依赖纯 JS 实现
 * 16 维零透视特征提取 + 可配置 MLP 前向推理
 * 严禁读取他人隐藏手牌或未公开底牌；仅基于己方手牌与公开信息。
 */
const fs = require('fs');
const path = require('path');
const { isMainCard, getCardPower, getCardScore, VALUE_RANK } = require('./rules');

const FEATURE_COUNT = 16;
const FEATURE_NAMES = Object.freeze([
  'isBankerTeam',
  'handRatio',
  'trumpRatio',
  'topTrumpRatio',
  'bigJokerNorm',
  'smallJokerNorm',
  'masterControlNorm',
  'pairCountNorm',
  'voidSuitRatio',
  'idleScoreNorm',
  'needFor120Norm',
  'outsideScoreNorm',
  'canReach120',
  'bottomBigJokersNorm',
  'knownVoidOppNorm',
  'isNextLeaderMyTeam'
]);

function clamp01(v) {
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

function clampRange(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function safeNum(v) {
  return Number.isFinite(v) ? v : 0;
}

/**
 * 提取 16 维零透视状态特征
 * @param {object} ctx
 *   hand, trumpSuit, currentLevel, isBankerTeam,
 *   idleScore, remainingOutsideScore, bottomBigJokers,
 *   knownVoidOppCount, isNextLeaderMyTeam
 * @returns {Float64Array} 长度 16
 */
function extractStateFeatures(ctx) {
  const hand = Array.isArray(ctx.hand) ? ctx.hand : [];
  const trumpSuit = ctx.trumpSuit;
  const currentLevel = ctx.currentLevel;
  const handLen = hand.length;

  let trumpCount = 0;
  let topTrumpCount = 0;
  let bigJokers = 0;
  let smallJokers = 0;
  let masterControl = 0;

  for (let i = 0; i < handLen; i++) {
    const c = hand[i];
    if (!c) continue;
    if (c.jokerType === 'big') bigJokers++;
    else if (c.jokerType === 'small') smallJokers++;
    if (isMainCard(c, trumpSuit, currentLevel)) {
      trumpCount++;
      if (c.jokerType || c.value === currentLevel) topTrumpCount++;
      if (getCardPower(c, trumpSuit, currentLevel) >= 7000) masterControl++;
    } else {
      if (c.value === 'A') masterControl++;
    }
  }

  const pairCount = countGroupCombos(hand);

  const voidSuits = countVoidSuits(hand, trumpSuit, currentLevel);

  const idleScore = safeNum(ctx.idleScore);
  const remainingOutsideScore = safeNum(ctx.remainingOutsideScore);
  const bottomBigJokers = safeNum(ctx.bottomBigJokers);
  const knownVoidOppCount = safeNum(ctx.knownVoidOppCount);
  const isBankerTeam = ctx.isBankerTeam ? 1 : 0;
  const isNextLeaderMyTeam = ctx.isNextLeaderMyTeam ? 1 : 0;

  const handRatio = clamp01(handLen / 39);
  const trumpRatio = handLen > 0 ? clamp01(trumpCount / handLen) : 0;
  const topTrumpRatio = handLen > 0 ? clamp01(topTrumpCount / handLen) : 0;
  const bigJokerNorm = clamp01(bigJokers / 3);
  const smallJokerNorm = clamp01(smallJokers / 3);
  const masterControlNorm = clamp01(masterControl / 10);
  const pairCountNorm = clamp01(pairCount / 10);
  const voidSuitRatio = clamp01(voidSuits / 4);
  const idleScoreNorm = clampRange(idleScore / 200, 0, 1.5);
  const needFor120Norm = clamp01(Math.max(0, 120 - idleScore) / 120);
  const outsideScoreNorm = clamp01(remainingOutsideScore / 300);
  const canReach120 = (idleScore + remainingOutsideScore >= 120) ? 1 : 0;
  const bottomBigJokersNorm = clamp01(bottomBigJokers / 3);
  const knownVoidOppNorm = clamp01(knownVoidOppCount / 8);

  const feats = new Float64Array(FEATURE_COUNT);
  feats[0] = isBankerTeam;
  feats[1] = handRatio;
  feats[2] = trumpRatio;
  feats[3] = topTrumpRatio;
  feats[4] = bigJokerNorm;
  feats[5] = smallJokerNorm;
  feats[6] = masterControlNorm;
  feats[7] = pairCountNorm;
  feats[8] = voidSuitRatio;
  feats[9] = idleScoreNorm;
  feats[10] = needFor120Norm;
  feats[11] = outsideScoreNorm;
  feats[12] = canReach120;
  feats[13] = bottomBigJokersNorm;
  feats[14] = knownVoidOppNorm;
  feats[15] = isNextLeaderMyTeam;
  return feats;
}

function countGroupCombos(hand) {
  const counts = {};
  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    if (!c) continue;
    const key = `${c.suit}|${c.value}`;
    counts[key] = (counts[key] || 0) + 1;
  }
  let combos = 0;
  for (const k in counts) {
    const n = counts[k];
    if (n >= 2) combos++;
    if (n >= 3) combos++;
  }
  return combos;
}

function countVoidSuits(hand, trumpSuit, currentLevel) {
  const suitHas = { spade: false, heart: false, diamond: false, club: false };
  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    if (!c) continue;
    if (isMainCard(c, trumpSuit, currentLevel)) continue;
    if (suitHas[c.suit] !== undefined) suitHas[c.suit] = true;
  }
  let voids = 0;
  for (const s in suitHas) {
    if (!suitHas[s]) voids++;
  }
  return voids;
}

/**
 * 纯 JS MLP 前向推理
 * 支持结构：{ layers: [{rows, cols, w: number[], b: number[]}], reluAfter: boolean[] }
 * @param {Float64Array|number[]} features 长度 16
 * @param {object} model 由 loadValueModel 加载的模型
 * @returns {number} 缩放至 [-110, 110] 的估值
 */
function predictValue(features, model) {
  if (!model || !model.layers || model.layers.length === 0) return 0;
  let input = features;
  for (let l = 0; l < model.layers.length; l++) {
    const layer = model.layers[l];
    const rows = layer.rows;
    const cols = layer.cols;
    const w = layer.w;
    const b = layer.b;
    const output = new Float64Array(rows);
    const isRelu = l < model.layers.length - 1;
    for (let r = 0; r < rows; r++) {
      let sum = b[r];
      const offset = r * cols;
      for (let c = 0; c < cols; c++) {
        sum += w[offset + c] * input[c];
      }
      output[r] = isRelu ? (sum > 0 ? sum : 0) : sum;
    }
    input = output;
  }
  const raw = input.length > 0 ? input[0] : 0;
  return clampRange(raw * 110, -110, 110);
}

let _cachedModel = null;
let _modelLoadAttempted = false;

function loadValueModel(modelPath) {
  if (_cachedModel) return _cachedModel;
  if (_modelLoadAttempted) return null;
  _modelLoadAttempted = true;
  const filePath = modelPath || path.join(__dirname, 'value-model.json');
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.layers) || data.layers.length === 0) return null;
    if (data.inputDim !== FEATURE_COUNT) return null;
    for (const layer of data.layers) {
      if (!layer || !Number.isFinite(layer.rows) || !Number.isFinite(layer.cols)) return null;
      if (!Array.isArray(layer.w) || layer.w.length !== layer.rows * layer.cols) return null;
      if (!Array.isArray(layer.b) || layer.b.length !== layer.rows) return null;
      for (let i = 0; i < layer.w.length; i++) {
        if (!Number.isFinite(layer.w[i])) return null;
      }
      for (let i = 0; i < layer.b.length; i++) {
        if (!Number.isFinite(layer.b[i])) return null;
      }
    }
    _cachedModel = data;
    return _cachedModel;
  } catch (_) {
    return null;
  }
}

function clearValueModelCache() {
  _cachedModel = null;
  _modelLoadAttempted = false;
}

module.exports = {
  FEATURE_COUNT,
  FEATURE_NAMES,
  extractStateFeatures,
  predictValue,
  loadValueModel,
  clearValueModelCache
};
