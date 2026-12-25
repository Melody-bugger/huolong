/**
 * 攉龙轻量价值网络（Value Net）—— 零依赖纯 JS 实现
 * Stage 91：24 维零透视特征提取 + 可配置 MLP 前向推理 + v2 模型维度校验与安全回退
 * 严禁读取他人隐藏手牌或未公开底牌；仅基于己方手牌与公开信息（含 ai-belief 公共线索）。
 */
const fs = require('fs');
const path = require('path');
const { isMainCard, getCardPower, getCardScore } = require('../rules');
const aiBelief = require('../ai-belief');

const FEATURE_COUNT = 24;
const FEATURE_NAMES = Object.freeze([
  // 0-2 进度与阵营
  'isBankerSide',
  'handLen',
  'playedTricks',
  // 3-6 得分与门槛
  'idleScore',
  'nextThresholdGap',
  'thresholdUrgency',
  'unseenPoints',
  // 7-13 己方牌力
  'myTrumpCount',
  'myMasterTrumps',
  'myTrumpPairs',
  'mySideMasters',
  'mySidePairs',
  'myVoidSideSuits',
  'myHandPoints',
  // 14-19 信念差
  'trumpGapVsEnemy',
  'remainingUnknownTrumps',
  'partnerKnownVoidCount',
  'enemyKnownVoidCount',
  'enemyDeclinedRuffSum',
  'hasLeadControl',
  // 20-23 残局与底牌
  'knownBottomPoints',
  'bottomSafety',
  'isBankerSeat',
  'isPairLeadThreat'
]);

const clamp01 = (v) => (v < 0 ? 0 : (v > 1 ? 1 : v));
const clampRange = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));
const safeNum = (v) => (Number.isFinite(v) ? v : 0);

const SUITS = ['spade', 'heart', 'diamond', 'club'];

/**
 * 提取 24 维零透视状态特征（全部由当前座位合法可见信息 + 公共信念/线索计算）
 * ctx 字段：hand, trumpSuit, currentLevel, isBankerTeam, idleScore, remainingOutsideScore,
 *   bottomBigJokers, knownVoidOppCount, isNextLeaderMyTeam, playedTricks, partnerVoidCount,
 *   enemyDeclinedRuffSum, remainingUnknownTrumps, enemyAvgTrumpEst, knownBottomPoints,
 *   bottomSafety, isBankerSeat, isPairLeadThreat, thresholds, belief
 */
function extractStateFeatures(ctx = {}) {
  const c = ctx || {};
  const hand = Array.isArray(c.hand) ? c.hand.filter(Boolean) : [];
  const trumpSuit = c.trumpSuit;
  const currentLevel = c.currentLevel !== undefined && c.currentLevel !== null ? c.currentLevel : c.trumpRank;
  const handLen = hand.length;

  let trumpCount = 0;
  let masterTrumps = 0;
  const pairKeyCounts = new Map();
  for (const card of hand) {
    if (!card) continue;
    const isMain = isMainCard(card, trumpSuit, currentLevel);
    if (isMain) {
      trumpCount++;
      if (card.jokerType || card.value === currentLevel) masterTrumps++;
    }
    const key = `${card.suit}|${card.value}`;
    pairKeyCounts.set(key, (pairKeyCounts.get(key) || 0) + 1);
  }

  let trumpPairs = 0;
  for (const [key, n] of pairKeyCounts.entries()) {
    if (n >= 2 && isMainForKey(key, trumpSuit, currentLevel)) trumpPairs += Math.floor(n / 2);
  }
  // 手牌分
  let handPoints = 0;
  for (const card of hand) handPoints += getCardScore(card && card.value);

  // 副牌花色：顶张数/对子数/断门数
  const sideSuitCounts = { spade: 0, heart: 0, diamond: 0, club: 0 };
  for (const card of hand) {
    if (!card) continue;
    if (!isMainCard(card, trumpSuit, currentLevel) && sideSuitCounts[card.suit] !== undefined) {
      sideSuitCounts[card.suit]++;
    }
  }
  let voidSideSuits = 0;
  for (const suit of SUITS) if (sideSuitCounts[suit] === 0) voidSideSuits++;
  const sideMasters = countSideMasters(hand, c.belief, trumpSuit, currentLevel);
  const sidePairs = countSidePairs(hand, trumpSuit, currentLevel);

  const idleScore = safeNum(c.idleScore);
  const remainingOutsideScore = safeNum(c.remainingOutsideScore);
  const knownVoidOppCount = safeNum(c.knownVoidOppCount);
  const isBankerTeam = c.isBankerTeam ? 1 : 0;
  const isNextLeaderMyTeam = c.isNextLeaderMyTeam ? 1 : 0;
  const playedTricks = c.playedTricks !== undefined ? safeNum(c.playedTricks) : 0;
  const partnerKnownVoidCount = c.partnerVoidCount !== undefined ? safeNum(c.partnerVoidCount) : 0;
  const enemyDeclinedRuffSum = c.enemyDeclinedRuffSum !== undefined ? safeNum(c.enemyDeclinedRuffSum) : (c.declinedRuffSum !== undefined ? safeNum(c.declinedRuffSum) : 0);
  const remainingUnknownTrumps = c.remainingUnknownTrumps !== undefined ? safeNum(c.remainingUnknownTrumps) : 0;
  const enemyAvgTrumpEst = c.enemyAvgTrumpEst !== undefined ? safeNum(c.enemyAvgTrumpEst) : 0;
  const knownBottomPoints = c.knownBottomPoints !== undefined ? safeNum(c.knownBottomPoints) : 0;
  const bottomSafety = c.bottomSafety !== undefined ? clampRange(safeNum(c.bottomSafety), 0, 1) : 0;
  const isBankerSeat = c.isBankerSeat !== undefined ? (c.isBankerSeat ? 1 : 0) : 0;
  const isPairLeadThreat = c.isPairLeadThreat !== undefined ? (c.isPairLeadThreat ? 1 : 0) : 0;

  const thresholds = resolveThresholds(c.thresholds);
  let nextThreshold = thresholds[thresholds.length - 1] + 40;
  for (const t of thresholds) {
    if (t > idleScore) { nextThreshold = t; break; }
  }
  const nextThresholdGap = clampRange(nextThreshold - idleScore, -40, 160);
  const urgencyRaw = computeUrgency(idleScore, remainingOutsideScore, thresholds);
  const unseenPoints = remainingOutsideScore;

  const handRatio = clamp01(handLen / 25);
  const playedTricksNorm = clamp01(playedTricks / 25);
  const idleScoreNorm = clampRange(idleScore / 200, -0.5, 1.6);
  const nextGapNorm = clampRange(nextThresholdGap / 40, -1, 4);
  const urgencyNorm = clampRange(urgencyRaw / 2, 0, 1.2);
  const unseenNorm = clamp01(unseenPoints / 200);
  const myTrumpNorm = clamp01(trumpCount / 15);
  const myMasterTrumpNorm = clamp01(masterTrumps / 4);
  const myTrumpPairNorm = clamp01(trumpPairs / 4);
  const mySideMasterNorm = clamp01(sideMasters / 6);
  const mySidePairNorm = clamp01(sidePairs / 6);
  const myVoidNorm = clamp01(voidSideSuits / 3);
  const myHandPointsNorm = clamp01(handPoints / 60);
  const trumpGap = clampRange(trumpCount - enemyAvgTrumpEst, -10, 10);
  const unknownTrumpsNorm = clamp01(remainingUnknownTrumps / 24);
  const partnerVoidNorm = clamp01(partnerKnownVoidCount / 3);
  const enemyVoidNorm = clamp01(knownVoidOppCount / 6);
  const enemyDeclinedNorm = clamp01(enemyDeclinedRuffSum / 4);
  const hasLeadControl = isNextLeaderMyTeam;
  const knownBottomNorm = isBankerSeat ? clamp01(knownBottomPoints / 40) : 0;
  const bottomSafetyNorm = clamp01(bottomSafety);
  const bankerFlag = isBankerSeat;
  const bankerBottomSafety = bankerFlag * bottomSafetyNorm;

  const feats = new Float64Array(FEATURE_COUNT);
  feats[0] = isBankerTeam;
  feats[1] = handRatio;
  feats[2] = playedTricksNorm;
  feats[3] = idleScoreNorm;
  feats[4] = nextGapNorm;
  feats[5] = urgencyNorm;
  feats[6] = unseenNorm;
  feats[7] = myTrumpNorm;
  feats[8] = myMasterTrumpNorm;
  feats[9] = myTrumpPairNorm;
  feats[10] = mySideMasterNorm;
  feats[11] = mySidePairNorm;
  feats[12] = myVoidNorm;
  feats[13] = myHandPointsNorm;
  feats[14] = trumpGap;
  feats[15] = unknownTrumpsNorm;
  feats[16] = partnerVoidNorm;
  feats[17] = enemyVoidNorm;
  feats[18] = enemyDeclinedNorm;
  feats[19] = hasLeadControl;
  feats[20] = knownBottomNorm;
  feats[21] = bankerBottomSafety;
  feats[22] = isBankerSeat;
  feats[23] = isPairLeadThreat;
  return feats;
}

function isMainForKey(key, trumpSuit, currentLevel) {
  const [suit, value] = String(key).split('|');
  if (value === 'BJ' || value === 'SJ') return true;
  if (value === currentLevel || value === '2') return true;
  return trumpSuit !== undefined && suit === trumpSuit;
}

function countSideMasters(hand, belief, trumpSuit, currentLevel) {
  let count = 0;
  for (const card of hand) {
    if (!card) continue;
    if (isMainCard(card, trumpSuit, currentLevel)) continue;
    if (belief && belief.remainingPool) {
      const higher = aiBelief.countRemainingHigherCards(belief, card, trumpSuit, currentLevel);
      if (higher === 0) count++;
    } else if (card.value === 'A') {
      count++;
    }
  }
  return count;
}

function countSidePairs(hand, trumpSuit, currentLevel) {
  const counts = new Map();
  for (const card of hand) {
    if (!card) continue;
    if (isMainCard(card, trumpSuit, currentLevel)) continue;
    const key = `${card.suit}|${card.value}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let pairs = 0;
  for (const n of counts.values()) pairs += Math.floor(n / 2);
  return pairs;
}

function resolveThresholds(input) {
  const clean = (arr) => {
    if (!Array.isArray(arr) || arr.length === 0) return null;
    const nums = arr.map(Number).filter(v => Number.isFinite(v)).sort((a, b) => a - b);
    return nums.length > 0 ? nums : null;
  };
  const fromInput = clean(input);
  if (fromInput) return fromInput;
  return [0, 40, 80, 120, 160, 200, 300];
}

// 与 ai-tactics.calcThresholdUrgency 同口径（1.0=基准；120 线最高 1.9；其余 1.45；不足以够线 0.40）
function computeUrgency(idleScore, remainingUnseenPoints, thresholds) {
  const score = Number.isFinite(Number(idleScore)) ? Number(idleScore) : 0;
  const remaining = Math.max(0, Number.isFinite(Number(remainingUnseenPoints)) ? Number(remainingUnseenPoints) : 0);
  let nextT = null;
  for (const t of thresholds) {
    if (t > score) { nextT = t; break; }
  }
  if (nextT === null) nextT = thresholds[thresholds.length - 1] + 40;
  const gap = nextT - score;
  if (gap > remaining + 40) return 0.40;
  if (nextT === 120 && gap <= 40) return 1.0 + 0.9 * (1 - gap / 40);
  if (nextT !== 120 && gap <= 25) return 1.0 + 0.45 * (1 - gap / 25);
  return 1.0;
}

function normalizeFeatures(features, model) {
  if (!model || !model.featMeans || !model.featStds) return features;
  const means = model.featMeans;
  const stds = model.featStds;
  const out = new Float64Array(FEATURE_COUNT);
  for (let i = 0; i < FEATURE_COUNT; i++) {
    const s = stds[i] >= 1e-6 ? stds[i] : 1;
    const m = Number.isFinite(means[i]) ? means[i] : 0;
    out[i] = (features[i] - m) / s;
  }
  return out;
}

/**
 * 纯 JS MLP 前向推理（支持特征标准化 + NaN 兜底）
 * 输出口径：内部 raw ∈ (-∞,∞) → 先 tanh 到 [-1,1]，再 ×110 对齐旧版 [-110,110]
 */
function predictValue(features, model) {
  if (!model || !Array.isArray(model.layers) || model.layers.length === 0) return 0;
  if (!features || features.length !== FEATURE_COUNT) return 0;
  if (model.inputDim !== undefined && Number(model.inputDim) !== FEATURE_COUNT) return 0;
  const input = normalizeFeatures(features, model);
  let act = input;
  for (let l = 0; l < model.layers.length; l++) {
    const layer = model.layers[l];
    const rows = layer.rows;
    const cols = layer.cols;
    const w = layer.w;
    const b = layer.b;
    if (cols !== act.length) return 0;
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

// v2 单位值输出：[-1, 1]（= predictValue / 110）
function predictUnitValue(features, model) {
  return predictValue(features, model) / 110;
}

const _MODEL_CACHE_MAX = 8;
let _modelCache = new Map();
let _loadFailedPaths = new Set();

function validateModelShape(data, rejectPath, modelPath) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.layers) || data.layers.length === 0) {
    rejectPath.add(modelPath);
    return false;
  }
  const inputDim = data.inputDim !== undefined ? Number(data.inputDim) : (data.featureDim !== undefined ? Number(data.featureDim) : null);
  const featureDim = data.featureDim !== undefined ? Number(data.featureDim) : null;
  if (inputDim !== FEATURE_COUNT) { rejectPath.add(modelPath); return false; }
  if (featureDim !== null && featureDim !== FEATURE_COUNT) { rejectPath.add(modelPath); return false; }
  if (data.version !== undefined && Number(data.version) !== 2) { rejectPath.add(modelPath); return false; }
  for (let l = 0; l < data.layers.length; l++) {
    const layer = data.layers[l];
    if (!layer || !Number.isInteger(layer.rows) || !Number.isInteger(layer.cols) || layer.rows <= 0 || layer.cols <= 0) {
      rejectPath.add(modelPath);
      return false;
    }
    if (l === 0 && layer.cols !== FEATURE_COUNT) { rejectPath.add(modelPath); return false; }
    if (l > 0 && layer.cols !== data.layers[l - 1].rows) { rejectPath.add(modelPath); return false; }
    if (l === data.layers.length - 1 && layer.rows !== 1) { rejectPath.add(modelPath); return false; }
    if (!Array.isArray(layer.w) || layer.w.length !== layer.rows * layer.cols) { rejectPath.add(modelPath); return false; }
    if (!Array.isArray(layer.b) || layer.b.length !== layer.rows) { rejectPath.add(modelPath); return false; }
    for (let i = 0; i < layer.w.length; i++) {
      if (!Number.isFinite(layer.w[i])) { rejectPath.add(modelPath); return false; }
    }
    for (let i = 0; i < layer.b.length; i++) {
      if (!Number.isFinite(layer.b[i])) { rejectPath.add(modelPath); return false; }
    }
  }
  const hasMeans = data.featMeans !== undefined;
  const hasStds = data.featStds !== undefined;
  if (hasMeans !== hasStds) { rejectPath.add(modelPath); return false; }
  if (hasMeans) {
    if (!Array.isArray(data.featMeans) || data.featMeans.length !== FEATURE_COUNT || !Array.isArray(data.featStds) || data.featStds.length !== FEATURE_COUNT) {
      rejectPath.add(modelPath);
      return false;
    }
    for (let i = 0; i < FEATURE_COUNT; i++) {
      if (!Number.isFinite(data.featMeans[i]) || !Number.isFinite(data.featStds[i])) { rejectPath.add(modelPath); return false; }
    }
  }
  return true;
}

function loadValueModel(modelPath) {
  const filePath = path.resolve(modelPath || path.join(__dirname, 'value-model.json'));
  if (_modelCache.has(filePath)) return _modelCache.get(filePath);
  if (_loadFailedPaths.has(filePath)) return null;
  try {
    if (!fs.existsSync(filePath)) { _loadFailedPaths.add(filePath); return null; }
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) { _loadFailedPaths.add(filePath); return null; }
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    if (!validateModelShape(data, _loadFailedPaths, filePath)) return null;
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

function getModelMeta(model) {
  if (!model) return null;
  return {
    version: model.version !== undefined ? Number(model.version) : (model.inputDim === 16 ? 1 : 2),
    featureDim: model.featureDim !== undefined ? Number(model.featureDim) : (model.inputDim !== undefined ? Number(model.inputDim) : null)
  };
}

const POS_ORDER = ['top', 'left', 'bottom', 'right'];

function partnerPosOf(pos) {
  const i = POS_ORDER.indexOf(pos);
  return i >= 0 ? POS_ORDER[(i + 2) % 4] : null;
}

function countPlayedTricks(playedHistory) {
  if (!Array.isArray(playedHistory)) return 0;
  let tricks = 0;
  let curLen = 0;
  let curLastPos = null;
  let curFirstPos = null;
  for (const item of playedHistory) {
    if (!item) continue;
    if (Array.isArray(item.plays)) { tricks++; curLen = 0; curLastPos = null; curFirstPos = null; continue; }
    if (Array.isArray(item.cards) && item.cards.length > 0) {
      const pos = item.position || POS_ORDER[Number(item.playerIndex)] || null;
      const idx = POS_ORDER.indexOf(pos);
      const lastIdx = POS_ORDER.indexOf(curLastPos);
      const firstIdx = POS_ORDER.indexOf(curFirstPos);
      const belongs = curLen > 0 && curLen < 4 && idx >= 0 && lastIdx >= 0 && idx === (lastIdx + 1) % 4 && idx !== firstIdx;
      if (belongs) { curLen++; curLastPos = pos; }
      else { if (curLen >= 4) tricks++; curLen = 1; curLastPos = pos; curFirstPos = pos; }
      if (curLen === 4) { tricks++; curLen = 0; curLastPos = null; curFirstPos = null; }
    }
  }
  if (curLen >= 4) tricks++;
  return tricks;
}

/**
 * 由"当前座位可见"的视图（env.getView 或 hint-ai 的 gs 结构）构造 24 维特征所需 ctx。
 * 严禁读取真实底牌（闲家仅当 view.visibleBottomCards 由公开规则给出时才用；buildBeliefState 会对 idle 拦截 bottomCards）。
 */
function buildFeatureContext(view = {}, extra = {}) {
  const v = view || {};
  const pos = v.position || extra.position || null;
  const mySeat = POS_ORDER.indexOf(pos);
  const bankerPos = v.bankerPosition || (v.bankerSeat !== undefined ? POS_ORDER[Number(v.bankerSeat)] : null);
  const bankerSeat = POS_ORDER.indexOf(bankerPos);
  const trumpSuit = v.trumpSuit;
  const currentLevel = v.currentLevel !== undefined && v.currentLevel !== null ? v.currentLevel : v.trumpRank;
  const hand = Array.isArray(v.hand) ? v.hand : (Array.isArray(extra.hand) ? extra.hand : []);
  const roundPlays = Array.isArray(v.roundPlays) ? v.roundPlays : [];
  const playedHistory = Array.isArray(v.playedHistory) ? v.playedHistory : [];
  const handCounts = v.handCounts || null;
  const isBankerSeat = mySeat >= 0 && mySeat === bankerSeat;
  const isBankerTeam = pos === 'top' || pos === 'bottom';
  const partnerPos = partnerPosOf(pos);
  const partnerIdx = POS_ORDER.indexOf(partnerPos);

  let belief = null;
  try {
    if (mySeat >= 0 && handCounts) {
      const hcArr = [0, 0, 0, 0];
      for (let s = 0; s < 4; s++) {
        const p = POS_ORDER[s];
        const n = Array.isArray(handCounts) ? handCounts[s] : (handCounts[p] !== undefined ? handCounts[p] : null);
        hcArr[s] = Number.isFinite(Number(n)) ? Math.max(0, Math.floor(Number(n))) : 0;
      }
      if (hcArr[mySeat] === 0 && hand.length > 0) hcArr[mySeat] = hand.length;
      const curTrick = roundPlays
        .filter(rp => rp && Array.isArray(rp.cards) && rp.cards.length > 0)
        .map(rp => ({ seat: POS_ORDER.indexOf(rp.position), cards: rp.cards }))
        .filter(p => p.seat >= 0);
      const canonHistory = Array.isArray(v.playedHistory) ? playedHistory : [];
      const pubBottom = mySeat !== bankerSeat && Array.isArray(v.visibleBottomCards) && v.visibleBottomCards.length > 0
        ? v.visibleBottomCards : null;
      belief = aiBelief.buildBeliefState({
        mySeat,
        myHand: hand,
        playedHistory: canonHistory,
        currentTrick: curTrick,
        bankerSeat,
        bottomCards: isBankerSeat && Array.isArray(v.visibleBottomCards) ? v.visibleBottomCards : (isBankerSeat && Array.isArray(extra.bottomCards) ? extra.bottomCards : null),
        publicBottomCards: pubBottom,
        trumpSuit,
        trumpRank: currentLevel,
        callHistory: Array.isArray(v.callHistory) ? v.callHistory : null,
        handCounts: hcArr
      });
    }
  } catch (_e) {
    belief = null;
  }

  let knownVoidOppCount = 0;
  let partnerVoidCount = 0;
  let enemyDeclinedRuffSum = 0;
  let remainingUnknownTrumps = 0;
  let enemyAvgTrumpEst = 0;
  if (belief) {
    for (let s = 0; s < 4; s++) {
      if (s === mySeat) continue;
      const size = belief.voidSuits && belief.voidSuits[s] ? belief.voidSuits[s].size : 0;
      if (s === partnerIdx) partnerVoidCount += size;
      else knownVoidOppCount += size;
    }
    const cues = belief.behaviorCues;
    if (cues && cues.declinedRuffCount) {
      for (let s = 0; s < 4; s++) {
        if (s === mySeat || s === partnerIdx) continue;
        enemyDeclinedRuffSum += Number(cues.declinedRuffCount[s]) || 0;
      }
    }
    remainingUnknownTrumps = aiBelief.countRemainingInEffectiveSuit(belief, 'TRUMP', trumpSuit, currentLevel);
    let unknownHandTotal = 0;
    let enemyHandTotal = 0;
    for (let s = 0; s < 4; s++) {
      if (s === mySeat) continue;
      const n = (belief.handCounts && belief.handCounts[s]) || 0;
      unknownHandTotal += n;
      if (s !== partnerIdx) enemyHandTotal += n;
    }
    const enemyShare = unknownHandTotal > 0 ? (enemyHandTotal / Math.max(1, unknownHandTotal)) * 0.5 : 0;
    enemyAvgTrumpEst = remainingUnknownTrumps * enemyShare;
  }

  let visibleBottomScore = 0;
  const visibleBottom = Array.isArray(v.visibleBottomCards) ? v.visibleBottomCards : (Array.isArray(extra.bottomCards) ? extra.bottomCards : null);
  if (isBankerSeat && visibleBottom) {
    for (const c of visibleBottom) visibleBottomScore += getCardScore(c && c.value);
  }

  // 是否有领出控制权：本墩为空时轮到谁（leader）是我方；本墩有牌时当前赢家是我方
  let hasLeadControl = false;
  if (roundPlays.length > 0) {
    const lead = roundPlays[0];
    const leadPos = lead && lead.position ? lead.position : null;
    let winnerPos = leadPos;
    let bestPower = -1;
    let bestIsMain = false;
    let bestType = 0;
    for (const rp of roundPlays) {
      if (!rp || !Array.isArray(rp.cards) || rp.cards.length === 0) continue;
      const cards = rp.cards;
      const isMain = cards.every(c => isMainCard(c, trumpSuit, currentLevel));
      const type = cards.length === 1 ? 1 : (cards.every(c => c.suit === cards[0].suit && c.value === cards[0].value) ? (cards.length >= 3 ? 3 : 2) : 0);
      if (type === 0) continue;
      const power = Math.max(...cards.map(c => getCardPower(c, trumpSuit, currentLevel)));
      const cmp = type > bestType || (type === bestType && ((isMain && !bestIsMain) || (isMain === bestIsMain && power > bestPower)));
      if (cmp) { bestType = type; bestIsMain = isMain; bestPower = power; winnerPos = rp.position; }
    }
    hasLeadControl = winnerPos === pos || winnerPos === partnerPos;
  } else {
    const turnPos = v.currentTurnPos || extra.currentTurnPos || null;
    hasLeadControl = turnPos === pos || turnPos === partnerPos;
  }

  // 对子领出威胁：当前领出为对手的对子/三张
  let isPairLeadThreat = false;
  if (roundPlays.length > 0 && roundPlays[0] && Array.isArray(roundPlays[0].cards) && roundPlays[0].cards.length >= 2) {
    const leadPos = roundPlays[0].position;
    isPairLeadThreat = leadPos !== pos && leadPos !== partnerPos;
  }

  const handLen = hand.length;
  let myTrumpCount = 0;
  for (const c of hand) if (c && isMainCard(c, trumpSuit, currentLevel)) myTrumpCount++;
  let bottomSafety = 0;
  if (isBankerSeat || isBankerTeam) {
    const bottomJokers = Number(v.bottomBigJokers) || 0;
    const ownMasterCount = hand.filter(c => c && (c.jokerType || c.value === currentLevel || c.value === '2')).length;
    bottomSafety = clamp01(0.25 + 0.2 * Math.min(2, ownMasterCount) + 0.25 * Math.min(2, bottomJokers) + (Number(v.idleScore || 0) < 120 ? 0.2 : -0.1) + (remainingUnknownTrumps === 0 ? 0.15 : 0));
  }

  return {
    hand,
    trumpSuit,
    currentLevel,
    isBankerTeam: isBankerTeam ? 1 : 0,
    idleScore: Number(v.idleScore) || 0,
    remainingOutsideScore: extra.remainingOutsideScore !== undefined ? extra.remainingOutsideScore : 0,
    bottomBigJokers: Number(v.bottomBigJokers) || 0,
    knownVoidOppCount,
    isNextLeaderMyTeam: hasLeadControl ? 1 : 0,
    playedTricks: countPlayedTricks(playedHistory),
    partnerVoidCount,
    enemyDeclinedRuffSum,
    remainingUnknownTrumps,
    enemyAvgTrumpEst,
    knownBottomPoints: visibleBottomScore,
    bottomSafety,
    isBankerSeat: isBankerSeat ? 1 : 0,
    isPairLeadThreat: isPairLeadThreat ? 1 : 0,
    belief,
    handLen,
    myTrumpCount
  };
}

module.exports = {
  FEATURE_COUNT,
  FEATURE_NAMES,
  MODEL_VERSION: 2,
  extractStateFeatures,
  predictValue,
  predictUnitValue,
  loadValueModel,
  clearValueModelCache,
  normalizeFeatures,
  getModelMeta,
  validateModelShape,
  buildFeatureContext,
  countPlayedTricks
};
