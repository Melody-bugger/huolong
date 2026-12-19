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

function normalizeFeatures(features, model) {
  if (!model.featMeans || !model.featStds) return features;
  const means = model.featMeans;
  const stds = model.featStds;
  const out = new Float64Array(FEATURE_COUNT);
  for (let i = 0; i < FEATURE_COUNT; i++) {
    const s = stds[i] >= 1e-6 ? stds[i] : 1;
    out[i] = (features[i] - means[i]) / s;
  }
  return out;
}

/**
 * 纯 JS MLP 前向推理（支持特征标准化 + NaN 兜底）
 */
function predictValue(features, model) {
  if (!model || !model.layers || model.layers.length === 0) return 0;
  const input = normalizeFeatures(features, model);
  let act = input;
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
        sum += w[offset + c] * act[c];
      }
      output[r] = isRelu ? (sum > 0 ? sum : 0) : sum;
    }
    act = output;
  }
  const raw = act.length > 0 ? act[0] : 0;
  if (!Number.isFinite(raw)) return 0;
  return clampRange(raw * 110, -110, 110);
}

const _MODEL_CACHE_MAX = 8;
let _modelCache = new Map();
let _loadFailedPaths = new Set();

function loadValueModel(modelPath) {
  const filePath = path.resolve(modelPath || path.join(__dirname, 'value-model.json'));
  if (_modelCache.has(filePath)) return _modelCache.get(filePath);
  if (_loadFailedPaths.has(filePath)) return null;
  try {
    if (!fs.existsSync(filePath)) {
      _loadFailedPaths.add(filePath);
      return null;
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > 1024 * 1024) {
      _loadFailedPaths.add(filePath);
      return null;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.layers) || data.layers.length === 0) {
      _loadFailedPaths.add(filePath);
      return null;
    }
    if (data.inputDim !== FEATURE_COUNT) {
      _loadFailedPaths.add(filePath);
      return null;
    }
    for (let l = 0; l < data.layers.length; l++) {
      const layer = data.layers[l];
      if (!layer || !Number.isInteger(layer.rows) || !Number.isInteger(layer.cols) || layer.rows <= 0 || layer.cols <= 0) {
        _loadFailedPaths.add(filePath);
        return null;
      }
      if (l === 0 && layer.cols !== FEATURE_COUNT) {
        _loadFailedPaths.add(filePath);
        return null;
      }
      if (l > 0 && layer.cols !== data.layers[l - 1].rows) {
        _loadFailedPaths.add(filePath);
        return null;
      }
      if (l === data.layers.length - 1 && layer.rows !== 1) {
        _loadFailedPaths.add(filePath);
        return null;
      }
      if (!Array.isArray(layer.w) || layer.w.length !== layer.rows * layer.cols) {
        _loadFailedPaths.add(filePath);
        return null;
      }
      if (!Array.isArray(layer.b) || layer.b.length !== layer.rows) {
        _loadFailedPaths.add(filePath);
        return null;
      }
      for (let i = 0; i < layer.w.length; i++) {
        if (!Number.isFinite(layer.w[i])) {
          _loadFailedPaths.add(filePath);
          return null;
        }
      }
      for (let i = 0; i < layer.b.length; i++) {
        if (!Number.isFinite(layer.b[i])) {
          _loadFailedPaths.add(filePath);
          return null;
        }
      }
    }
    const hasMeans = data.featMeans !== undefined;
    const hasStds = data.featStds !== undefined;
    if (hasMeans !== hasStds) {
      _loadFailedPaths.add(filePath);
      return null;
    }
    if (hasMeans) {
      if (!Array.isArray(data.featMeans) || data.featMeans.length !== FEATURE_COUNT || !Array.isArray(data.featStds) || data.featStds.length !== FEATURE_COUNT) {
        _loadFailedPaths.add(filePath);
        return null;
      }
      for (let i = 0; i < FEATURE_COUNT; i++) {
        if (!Number.isFinite(data.featMeans[i]) || !Number.isFinite(data.featStds[i])) {
          _loadFailedPaths.add(filePath);
          return null;
        }
      }
    }
    if (_modelCache.size >= _MODEL_CACHE_MAX) {
      const oldestKey = _modelCache.keys().next().value;
      _modelCache.delete(oldestKey);
    }
    _modelCache.set(filePath, data);
    return data;
  } catch (_) {
    _loadFailedPaths.add(filePath);
    return null;
  }
}

function clearValueModelCache() {
  _modelCache = new Map();
  _loadFailedPaths = new Set();
}

module.exports = {
  FEATURE_COUNT,
  FEATURE_NAMES,
  extractStateFeatures,
  predictValue,
  loadValueModel,
  clearValueModelCache,
  normalizeFeatures
};
