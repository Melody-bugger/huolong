/**
 * 攉龙残局 PIMC（约束信念世界采样 + Alpha-Beta）+ 中局 2-Trick 截断 PIMC
 * Stage 91：等价牌剪枝 + 相对分置换表 + 扩深 <=8 手 + 贝叶斯加权鲁棒聚合。
 * 纯模块：无 DOM、无全局随机副作用（rng 可注入，默认确定性种子）。
 * 触发：myHand.length <= 8 && legalPlays.length >= 2 && enablePimc !== false。
 * 红线：搜索域为"闲家阵营从当前状态到终局的相对净得分 delta"（含末墩抠底），
 *       非线性门槛效用 tierDelta(base+delta) 只在根层聚合时施加，置换表绝不缓存门槛效用。
 */
const {
  getCardScore,
  getCardPower,
  getPlayType
} = require('./rules');
const {
  getEffSuit,
  normalizeCard,
  sampleWorldHands,
  sampleWeightedWorlds,
  countRemainingInEffectiveSuit
} = require('./ai-belief');
const valueNet = require('./value-net');

// 常量来源：docs/plan.md Stage90 Task4（TOP_BRANCH=3 / 候选 TopK=5）/ Stage91 Task3（扩深 <=8）
const TOP_BRANCH = 3;
const PIMC_MAX_CANDIDATES = 5;
// Stage 91 扩深：残局手数上限 6 → 8
const PIMC_MAX_HAND = 8;
// settlement.js 当前抠底按底牌分原值计入（无 2/4/8 倍率），故 lastTrickMult 固定为 1
const LAST_TRICK_BOTTOM_MULT = 1;
// settlement.js 未导出 thresholds 常量；沿用 Task3 阶梯 [0,40,80,120,160,200] 并补 300（闲家打通线）
const TIER_THRESHOLDS = Object.freeze([0, 40, 80, 120, 160, 200, 300]);

// 中局 2-Trick 截断 PIMC 预算（docs/plan.md Stage91 Task3 第 5 条 / Task 5.4）
const MID_PIMC = Object.freeze({
  TOP_K: 4,
  W: 6,
  T_MAX: 45,
  HAND_MIN: 9,
  HAND_MAX: 16,
  GREEDY_TOP: 2,
  SIM_TRICKS: 2
});

// 置换表边界标记
const TT_FLAG = Object.freeze({ EXACT: 0, LOWER: 1, UPPER: 2 });

// 审计修复①：临时运行统计（节点截断率/降级率），供 BENCH 复式量化 hand===6 截断频率与 TT+扩深参数依据；
// 仅内存计数器，可 getPimcRuntimeStats() 读取、resetPimcRuntimeStats() 清零，不进入任何出牌决策。
const RUNTIME_STATS = {
  calls: 0,
  solvedCalls: 0,
  nullCalls: 0,
  nodeCapStops: 0,
  deadlineStops: 0,
  worldsAttempted: 0,
  worldsUsed: 0,
  byHand: {}
};

function recordPimcCall(handLen, solved, info) {
  const h = Math.min(64, Math.max(0, Math.floor(Number(handLen) || 0)));
  if (!RUNTIME_STATS.byHand[h]) {
    RUNTIME_STATS.byHand[h] = { calls: 0, solved: 0, nullCalls: 0, nodeCapStops: 0, deadlineStops: 0, worldsAttempted: 0, worldsUsed: 0 };
  }
  const b = RUNTIME_STATS.byHand[h];
  RUNTIME_STATS.calls++;
  b.calls++;
  if (solved) {
    RUNTIME_STATS.solvedCalls++;
    b.solved++;
  } else {
    RUNTIME_STATS.nullCalls++;
    b.nullCalls++;
  }
  if (info) {
    RUNTIME_STATS.worldsAttempted += info.worldsAttempted || 0;
    RUNTIME_STATS.worldsUsed += info.worldsUsed || 0;
    RUNTIME_STATS.nodeCapStops += info.nodeCapStops || 0;
    RUNTIME_STATS.deadlineStops += info.deadlineStops || 0;
    b.worldsAttempted += info.worldsAttempted || 0;
    b.worldsUsed += info.worldsUsed || 0;
    b.nodeCapStops += info.nodeCapStops || 0;
    b.deadlineStops += info.deadlineStops || 0;
  }
}

function getPimcRuntimeStats() {
  const attempted = RUNTIME_STATS.worldsAttempted;
  return {
    calls: RUNTIME_STATS.calls,
    solvedCalls: RUNTIME_STATS.solvedCalls,
    nullCalls: RUNTIME_STATS.nullCalls,
    nodeCapStops: RUNTIME_STATS.nodeCapStops,
    deadlineStops: RUNTIME_STATS.deadlineStops,
    worldsAttempted: attempted,
    worldsUsed: RUNTIME_STATS.worldsUsed,
    nodeCapRate: attempted > 0 ? RUNTIME_STATS.nodeCapStops / attempted : 0,
    deadlineStopRate: attempted > 0 ? RUNTIME_STATS.deadlineStops / attempted : 0,
    degradeRate: RUNTIME_STATS.calls > 0 ? RUNTIME_STATS.nullCalls / RUNTIME_STATS.calls : 0,
    byHand: JSON.parse(JSON.stringify(RUNTIME_STATS.byHand))
  };
}

function resetPimcRuntimeStats() {
  RUNTIME_STATS.calls = 0;
  RUNTIME_STATS.solvedCalls = 0;
  RUNTIME_STATS.nullCalls = 0;
  RUNTIME_STATS.nodeCapStops = 0;
  RUNTIME_STATS.deadlineStops = 0;
  RUNTIME_STATS.worldsAttempted = 0;
  RUNTIME_STATS.worldsUsed = 0;
  RUNTIME_STATS.byHand = {};
}

/**
 * 两级降级阀 + 调用方 maxThinkMs 预算收紧（Stage 91 扩深版）：
 * lag<30：hand<=6 → W=14/T_max=60ms/N_max=4000；7<=hand<=8 → W=10/T_max=60ms/N_max=3500；
 * 30<=lag<80 → W=4/T_max=20ms/N_max=1000；lag>=80 返回 null。
 * 若传入 maxThinkMs（线上 VIP 18ms / 机器人 8ms 等），T_max=min(base.T_max, maxThinkMs)，
 * 并按预算限制世界数：<=8ms → W<=2，<=18ms → W<=4，<=30ms → W<=6；预算<=0 直接返回 null。
 * 世界数不足 2 时 solvePimc 返回 null，由调用方回退旧残局逻辑，确保不超预算。
 */
function computePimcValve(lagMs, maxThinkMs, handLen) {
  const lag = Number.isFinite(Number(lagMs)) ? Math.max(0, Number(lagMs)) : 0;
  const h = Number.isFinite(Number(handLen)) ? Math.max(0, Math.floor(Number(handLen))) : PIMC_MAX_HAND;
  let base;
  if (lag < 30) {
    if (h <= 6) base = { W: 14, T_max: 60, N_max: 4000, level: 0 };
    else if (h <= 8) base = { W: 10, T_max: 60, N_max: 3500, level: 0 };
    else base = { W: 12, T_max: 60, N_max: 2500, level: 0 };
  } else if (lag < 80) {
    base = { W: 4, T_max: 20, N_max: 1000, level: 1 };
  } else {
    return null;
  }
  if (maxThinkMs !== undefined && maxThinkMs !== null && Number.isFinite(Number(maxThinkMs))) {
    const budget = Number(maxThinkMs);
    if (budget <= 0) return null;
    const tMax = Math.min(base.T_max, budget);
    let wCap = base.W;
    if (budget <= 8) wCap = Math.min(wCap, 2);
    else if (budget <= 18) wCap = Math.min(wCap, 4);
    else if (budget <= 30) wCap = Math.min(wCap, 6);
    return { ...base, W: Math.max(1, wCap), T_max: tMax, maxThinkMs: budget, budgetScaled: true };
  }
  return base;
}

function tierDelta(finalIdleScore) {
  const score = Number.isFinite(Number(finalIdleScore)) ? Number(finalIdleScore) : 0;
  let idx = 0;
  for (let i = 0; i < TIER_THRESHOLDS.length; i++) {
    if (score >= TIER_THRESHOLDS[i]) idx = i;
    else break;
  }
  return idx;
}

// 根层非线性门槛效用（闲家口径）：tierDelta(base+delta)×50 + delta×0.5
function solvedUtilityFromDelta(delta, baseIdleScore) {
  const d = Number.isFinite(Number(delta)) ? Number(delta) : 0;
  const base = Number.isFinite(Number(baseIdleScore)) ? Number(baseIdleScore) : 0;
  return tierDelta(base + d) * 50 + d * 0.5;
}

function cardPower(card, trumpSuit, trumpRank) {
  return getCardPower(normalizeCard(card) || card, trumpSuit, trumpRank);
}

function playPower(cards, trumpSuit, trumpRank) {
  let max = -Infinity;
  for (const c of cards) {
    const p = cardPower(c, trumpSuit, trumpRank);
    if (p > max) max = p;
  }
  return max === -Infinity ? 0 : max;
}

function playScore(cards) {
  let sum = 0;
  for (const c of cards) sum += getCardScore(c && c.value);
  return sum;
}

function sumPower(cards, trumpSuit, trumpRank) {
  let sum = 0;
  for (const c of cards) sum += cardPower(c, trumpSuit, trumpRank);
  return sum;
}

function playSignature(cards) {
  return cards.map(c => `${c.suit}|${c.value}`).sort().join(',');
}

function findTrickWinner(plays, trumpSuit, trumpRank) {
  if (!Array.isArray(plays) || plays.length === 0) return null;
  const lead = plays[0];
  const leadCards = Array.isArray(lead.cards) ? lead.cards : [];
  if (leadCards.length === 0) return null;
  const leadEff = getEffSuit(leadCards[0], trumpSuit, trumpRank);
  let winner = {
    seat: lead.seat,
    type: getPlayType(leadCards),
    isMain: leadEff === 'TRUMP',
    power: playPower(leadCards, trumpSuit, trumpRank)
  };
  for (let i = 1; i < plays.length; i++) {
    const p = plays[i];
    if (!p || !Array.isArray(p.cards) || p.cards.length === 0) continue;
    const c0 = p.cards[0];
    const cEff = getEffSuit(c0, trumpSuit, trumpRank);
    const cIsMain = cEff === 'TRUMP';
    const cType = getPlayType(p.cards);
    if (cType === 0) continue;
    const cPower = playPower(p.cards, trumpSuit, trumpRank);
    const canCompete = cIsMain || (!winner.isMain && cEff === leadEff);
    if (!canCompete) continue;
    const wins = (cIsMain && !winner.isMain) ||
      (cType > winner.type) ||
      (cType === winner.type && cPower > winner.power);
    if (wins) {
      winner = { seat: p.seat, type: cType, isMain: cIsMain, power: cPower };
    }
  }
  return winner;
}

function beatsWinner(play, trick, trumpSuit, trumpRank) {
  if (!Array.isArray(trick) || trick.length === 0) return false;
  const winner = findTrickWinner(trick, trumpSuit, trumpRank);
  if (!winner) return false;
  const cType = getPlayType(play);
  if (cType === 0) return false;
  const leadEff = getEffSuit(trick[0].cards[0], trumpSuit, trumpRank);
  const playEff = getEffSuit(play[0], trumpSuit, trumpRank);
  const cIsMain = playEff === 'TRUMP';
  const cPower = playPower(play, trumpSuit, trumpRank);
  if (cIsMain && !winner.isMain) return true;
  if (winner.isMain && !cIsMain) return false;
  if (!cIsMain && !winner.isMain && playEff !== leadEff) return false;
  if (cType > winner.type) return true;
  if (cType < winner.type) return false;
  return cPower > winner.power;
}

function combinations(arr, k) {
  const out = [];
  if (k <= 0) return [[]];
  if (k > arr.length) return out;
  const cur = [];
  const pick = (start) => {
    if (cur.length === k) {
      out.push(cur.slice());
      return;
    }
    for (let i = start; i <= arr.length - (k - cur.length); i++) {
      cur.push(arr[i]);
      pick(i + 1);
      cur.pop();
    }
  };
  pick(0);
  return out;
}

function dedupPlays(plays) {
  const seen = new Set();
  const out = [];
  for (const p of plays) {
    if (!p || p.length === 0) continue;
    const sig = playSignature(p);
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(p);
  }
  return out;
}

function generateLegalPlays(hand, trick, trumpSuit, trumpRank, maxActions = TOP_BRANCH) {
  const cards = Array.isArray(hand) ? hand.filter(Boolean) : [];
  if (cards.length === 0) return [];
  const isLead = !Array.isArray(trick) || trick.length === 0;
  let allPlays = [];

  if (isLead) {
    const groups = new Map();
    for (const c of cards) {
      const nc = normalizeCard(c);
      const key = `${nc ? nc.suit : c.suit}|${nc ? nc.value : c.value}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    }
    for (const grp of groups.values()) {
      const maxLen = Math.min(3, grp.length);
      for (let len = 1; len <= maxLen; len++) allPlays.push(grp.slice(0, len));
    }
  } else {
    const leadCards = trick[0].cards;
    const n = Math.min(leadCards.length, cards.length);
    if (n <= 0) return [];
    const leadEff = getEffSuit(leadCards[0], trumpSuit, trumpRank);
    const match = cards.filter(c => getEffSuit(c, trumpSuit, trumpRank) === leadEff);
    if (match.length >= n) {
      for (const combo of combinations(match, n)) allPlays.push(combo);
    } else {
      const matchSet = new Set(match);
      const others = cards.filter(c => !matchSet.has(c));
      const needMore = n - match.length;
      for (const combo of combinations(others, needMore)) {
        allPlays.push([...match, ...combo]);
      }
    }
  }
  allPlays = dedupPlays(allPlays);
  if (allPlays.length <= 1) return allPlays;
  if (allPlays.length <= maxActions) return allPlays;

  const info = allPlays.map((p, idx) => ({
    p,
    idx,
    score: playScore(p),
    power: playPower(p, trumpSuit, trumpRank),
    sumPow: sumPower(p, trumpSuit, trumpRank)
  }));

  const picked = [];
  const pickedSet = new Set();
  const add = (entry) => {
    if (!entry || pickedSet.has(entry.p)) return;
    pickedSet.add(entry.p);
    picked.push(entry.p);
  };

  if (isLead) {
    const minWaste = [...info].sort((a, b) =>
      a.score - b.score || a.sumPow - b.sumPow || a.p.length - b.p.length || a.idx - b.idx)[0];
    const maxScore = [...info].sort((a, b) =>
      b.score - a.score || a.sumPow - b.sumPow || a.idx - b.idx)[0];
    const maxPower = [...info].sort((a, b) =>
      b.power - a.power || b.score - a.score || b.idx - a.idx)[0];
    add(minWaste);
    add(maxScore);
    add(maxPower);
  } else {
    const beating = info.filter(e => beatsWinner(e.p, trick, trumpSuit, trumpRank));
    const minBeat = beating.length > 0
      ? [...beating].sort((a, b) => a.power - b.power || a.sumPow - b.sumPow || a.idx - b.idx)[0]
      : null;
    const maxScore = [...info].sort((a, b) =>
      b.score - a.score || a.sumPow - b.sumPow || a.idx - b.idx)[0];
    const minWaste = [...info].sort((a, b) =>
      a.score - b.score || a.sumPow - b.sumPow || a.idx - b.idx)[0];
    add(minBeat);
    add(maxScore);
    add(minWaste);
  }

  if (picked.length < maxActions) {
    const rest = [...info].sort((a, b) => a.sumPow - b.sumPow || a.score - b.score || a.idx - b.idx);
    for (const e of rest) {
      if (picked.length >= maxActions) break;
      add(e);
    }
  }
  return picked.slice(0, maxActions);
}

/**
 * Stage 91 Task 3：等价牌剪枝（仅单张候选，4 条件全真才归并，保留牌力最小 1 张）。
 * ① cardPoints 完全相同（严禁 5/10/K 与 0 分牌合并，也严禁 5 与 10/K 合并）；
 * ② 均不拆现有对子/拖拉机（候选牌在手牌中 key 计数必须为 1）；
 * ③ 当前世界其余 3 家剩余手牌 + 本墩已出牌中，不存在同有效花色牌 x 使 power(c1)<power(x)<power(c2)；
 * ④ 副级牌（power=7000）同级混排仅在"先出为大无区分"时归并（跨花色同级副级牌）。
 * worldState: { hands: {0..3: cards}, mySeat, currentTrick: plays, hand: 出牌者当前手牌 }
 */
function pruneEquivalentMoves(legalPlays, worldState, trumpInfo) {
  // 兼容两种形态：PIMC 搜索内部为裸牌组数组 [card,...]，线上调用为包装对象 {cards:[...]}
  const getPlayCards = (p) => {
    if (p && Array.isArray(p.cards)) return p.cards;
    if (Array.isArray(p)) return p;
    return null;
  };
  const items = Array.isArray(legalPlays)
    ? legalPlays.filter(p => {
      const cards = getPlayCards(p);
      return !!cards && cards.length > 0;
    })
    : [];
  if (items.length <= 1) return items.slice();
  const trumpSuit = trumpInfo && trumpInfo.trumpSuit !== undefined ? trumpInfo.trumpSuit : (worldState && worldState.trumpSuit);
  const trumpRank = trumpInfo && trumpInfo.trumpRank !== undefined ? trumpInfo.trumpRank : (worldState && worldState.trumpRank);
  const hand = worldState && Array.isArray(worldState.hand) ? worldState.hand : null;
  if (!worldState || !worldState.hands) return items.slice();

  const others = [];
  const mySeatNum = Number(worldState.mySeat);
  for (let s = 0; s < 4; s++) {
    if (Number.isInteger(mySeatNum) && s === mySeatNum) continue;
    const h = Array.isArray(worldState.hands[s]) ? worldState.hands[s] : [];
    for (const c of h) if (c) others.push(c);
  }
  const trickCards = [];
  if (Array.isArray(worldState.currentTrick)) {
    for (const p of worldState.currentTrick) {
      const cards = getPlayCards(p);
      if (cards) {
        for (const c of cards) if (c) trickCards.push(c);
      }
    }
  }

  const handKeyCounts = new Map();
  if (hand) {
    for (const c of hand) {
      const nc = normalizeCard(c);
      if (!nc) continue;
      const k = `${nc.suit}|${nc.value}`;
      handKeyCounts.set(k, (handKeyCounts.get(k) || 0) + 1);
    }
  }

  const singles = [];
  items.forEach((p, idx) => {
    const cards = getPlayCards(p);
    if (!cards || cards.length !== 1) return;
    const nc = normalizeCard(cards[0]);
    if (!nc) return;
    const isSideRank = trumpRank !== undefined && trumpRank !== null &&
      nc.value === trumpRank && nc.suit !== trumpSuit && !nc.isJoker && !nc.jokerType;
    singles.push({
      idx,
      play: p,
      score: getCardScore(nc.value),
      power: getCardPower(nc, trumpSuit, trumpRank),
      eff: getEffSuit(nc, trumpSuit, trumpRank),
      isSideRank,
      singleton: hand ? (handKeyCounts.get(`${nc.suit}|${nc.value}`) || 0) === 1 : false
    });
  });
  if (singles.length <= 1) return items.slice();

  const betweenCache = new Map();
  const hasBetween = (lowPower, highPower, eff) => {
    const ck = `${eff}|${lowPower}|${highPower}`;
    if (betweenCache.has(ck)) return betweenCache.get(ck);
    let found = false;
    const check = (card) => {
      if (found) return;
      const nc = normalizeCard(card);
      if (!nc) return;
      if (getEffSuit(nc, trumpSuit, trumpRank) !== eff) return;
      const p = getCardPower(nc, trumpSuit, trumpRank);
      if (p > lowPower && p < highPower) found = true;
    };
    for (const c of others) check(c);
    for (const c of trickCards) check(c);
    betweenCache.set(ck, found);
    return found;
  };

  const parent = singles.map((_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (i, j) => {
    const a = find(i);
    const b = find(j);
    if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
  };

  for (let i = 0; i < singles.length; i++) {
    for (let j = i + 1; j < singles.length; j++) {
      const a = singles[i];
      const b = singles[j];
      if (a.score !== b.score) continue;
      if (!a.singleton || !b.singleton) continue;
      const lo = a.power <= b.power ? a : b;
      const hi = a.power <= b.power ? b : a;
      let mergeable = false;
      if (a.eff === b.eff) {
        mergeable = !hasBetween(lo.power, hi.power, a.eff);
      } else if (a.isSideRank && b.isSideRank) {
        mergeable = true;
      }
      if (mergeable) union(i, j);
    }
  }

  const keepIdx = new Map();
  for (let i = 0; i < singles.length; i++) {
    const root = find(i);
    const cur = keepIdx.get(root);
    if (cur === undefined) keepIdx.set(root, i);
    else {
      const a = singles[cur];
      const b = singles[i];
      if (b.power < a.power || (b.power === a.power && b.idx < a.idx)) keepIdx.set(root, i);
    }
  }
  const singleIdxSet = new Set(singles.map(s => s.idx));
  const keptSingleIdx = new Set();
  for (const rootKeep of keepIdx.values()) keptSingleIdx.add(singles[rootKeep].idx);
  const out = [];
  items.forEach((p, idx) => {
    if (!singleIdxSet.has(idx) || keptSingleIdx.has(idx)) out.push(p);
  });
  return out;
}

/**
 * Stage 91 Task 3：相对分置换表（每采样世界独立新建，世界结束释放）。
 * key = 4 家剩余手牌排序串 | currentLeader | currentTrickPlayedCards | currentBestSeat | currentTrickPoints | idleDeltaSoFar
 * value = { exactDeltaIdlePoints, flag: EXACT|LOWER|UPPER, bestMoveIdx }（与 baseIdleScore 无关的相对净得分）
 */
function createTranspositionTable() {
  return new Map();
}

function ttStateKey(curHands, trick, state, turnSeat, trumpSuit, trumpRank) {
  const parts = [];
  for (let s = 0; s < 4; s++) {
    const h = (curHands[s] || [])
      .map(c => `${c && c.suit}|${c && c.value}`)
      .sort();
    parts.push(h.join('+'));
  }
  const plays = Array.isArray(trick) ? trick : [];
  const leader = plays.length > 0 && plays[0] && plays[0].seat !== undefined ? plays[0].seat : turnSeat;
  parts.push(String(leader));
  const tc = [];
  for (const p of plays) {
    if (p && Array.isArray(p.cards)) {
      tc.push(`${p.seat}:${p.cards.map(c => `${c && c.suit}|${c && c.value}`).sort().join('+')}`);
    }
  }
  parts.push(tc.join('>'));
  const winnerInfo = plays.length > 0 ? findTrickWinner(plays, trumpSuit, trumpRank) : null;
  parts.push(String(winnerInfo ? winnerInfo.seat : -1));
  let trickPoints = 0;
  for (const p of plays) {
    if (p && Array.isArray(p.cards)) {
      for (const c of p.cards) trickPoints += getCardScore(c && c.value);
    }
  }
  parts.push(String(trickPoints));
  parts.push(String(state.idleDelta || 0));
  return parts.join('|');
}

// CVaR_0.2：按 U 升序累计权重前 20% 的加权均值（下尾条件风险）
function cvarLowerTail(entries, tailFraction) {
  if (!Array.isArray(entries) || entries.length === 0) return 0;
  const sorted = entries.slice().sort((a, b) => a.u - b.u);
  const totalW = sorted.reduce((s, e) => s + Math.max(0, Number(e.w) || 0), 0);
  if (!(totalW > 0)) return sorted[0].u;
  const target = totalW * tailFraction;
  let acc = 0;
  let sum = 0;
  for (const e of sorted) {
    if (acc >= target - 1e-12) break;
    const w = Math.max(0, Number(e.w) || 0);
    const take = Math.min(w, target - acc);
    if (take <= 0) break;
    sum += take * e.u;
    acc += take;
  }
  return acc > 0 ? sum / acc : sorted[0].u;
}

// RobustScore(a) = 0.80·μ + 0.20·CVaR_0.2 − 0.10·σ
function aggregateRobustScores(perCandidate, topCandidates, worldWeights, worldsUsed) {
  const usedWeightTotal = worldWeights.reduce((s, w) => s + Math.max(0, Number(w) || 0), 0);
  const normWeights = worldWeights.map((w) => {
    const v = Math.max(0, Number(w) || 0);
    return usedWeightTotal > 0 ? v / usedWeightTotal : 1 / worldsUsed;
  });
  return topCandidates.map((item, i) => {
    const entries = perCandidate[i].map((r, k) => ({ u: r.u, delta: r.delta || 0, w: normWeights[k] }));
    let mean = 0;
    for (const e of entries) mean += e.w * e.u;
    let variance = 0;
    for (const e of entries) variance += e.w * (e.u - mean) * (e.u - mean);
    const sd = Math.sqrt(Math.max(0, variance));
    const cvar = cvarLowerTail(entries, 0.2);
    const score = 0.80 * mean + 0.20 * cvar - 0.10 * sd;
    let deltaMean = 0;
    for (const e of entries) deltaMean += e.w * e.delta;
    return {
      item,
      cards: item.cards,
      mean,
      sd,
      cvar,
      score,
      deltaMean,
      count: entries.length,
      originalIndex: i,
      heuristicUtility: Number.isFinite(Number(item.utility)) ? Number(item.utility) : -Infinity
    };
  });
}

// tie-break：top2 RobustScore 差 < 2.0 时取启发式效用高者（沿用 Stage90 行为）
function pickRobustChoice(ranked) {
  let chosen = ranked[0];
  if (ranked.length >= 2) {
    const diff = ranked[0].score - ranked[1].score;
    if (Math.abs(diff) < 2.0) {
      const a = ranked[0];
      const b = ranked[1];
      if (b.heuristicUtility > a.heuristicUtility ||
        (b.heuristicUtility === a.heuristicUtility && b.originalIndex < a.originalIndex)) {
        chosen = b;
      }
    }
  }
  return chosen;
}

function removeCards(hand, cards) {
  const out = hand.slice();
  for (const card of cards) {
    let idx = out.indexOf(card);
    if (idx === -1 && card && card.id) idx = out.findIndex(c => c && c.id === card.id);
    if (idx >= 0) out.splice(idx, 1);
  }
  return out;
}

function removeCardsInPlace(handArr, cards) {
  for (const card of cards) {
    let idx = handArr.indexOf(card);
    if (idx === -1 && card && card.id) idx = handArr.findIndex(c => c && c.id === card.id);
    if (idx >= 0) handArr.splice(idx, 1);
  }
}

function remainingCardCount(hands) {
  let total = 0;
  for (let s = 0; s < 4; s++) total += (hands[s] || []).length;
  return total;
}

function createDefaultRng(params) {
  const hand = params.hand || (params.belief && params.belief.myHand) || [];
  const trick = params.currentTrick || [];
  let seedStr = `${params.mySeat}|${params.bankerSeat}|${params.trumpSuit}|${params.trumpRank}|${params.baseIdleScore}|${params.rngTag || ''}`;
  for (const c of hand) seedStr += `|${c && c.suit}:${c && c.value}:${c && c.id}`;
  if (Array.isArray(trick)) {
    for (const p of trick) {
      if (p && Array.isArray(p.cards)) for (const c of p.cards) seedStr += `|${p.seat}:${c && c.suit}:${c && c.value}`;
    }
  }
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = (h >>> 0) || 987654321;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickParam(params, key) {
  if (!params) return undefined;
  if (params[key] !== undefined) return params[key];
  if (params.ctx && params.ctx[key] !== undefined) return params.ctx[key];
  return undefined;
}

function normalizeTrickInput(input) {
  let plays = [];
  if (Array.isArray(input)) plays = input;
  else if (input && Array.isArray(input.plays)) plays = input.plays;
  const out = [];
  for (const p of plays) {
    if (!p || !Array.isArray(p.cards) || p.cards.length === 0) continue;
    const seat = Number(p.seat);
    if (!Number.isInteger(seat) || seat < 0 || seat > 3) continue;
    out.push({ seat, cards: p.cards.filter(Boolean) });
  }
  return out;
}

function normalizeHandCountsArray(hc) {
  if (Array.isArray(hc)) {
    const out = [];
    for (let i = 0; i < 4; i++) out[i] = Math.max(0, Math.floor(Number(hc[i]) || 0));
    return out;
  }
  if (hc && typeof hc === 'object') {
    const out = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) out[i] = Math.max(0, Math.floor(Number(hc[i]) || 0));
    return out;
  }
  return null;
}

function resolveSolverContext(params, belief) {
  const mySeat = Number(pickParam(params, 'mySeat'));
  const bankerRaw = pickParam(params, 'bankerSeat');
  const bankerSeat = Number.isFinite(Number(bankerRaw)) ? Number(bankerRaw) : -1;
  const trumpSuit = pickParam(params, 'trumpSuit');
  const trumpRaw = pickParam(params, 'trumpRank');
  const trumpRank = trumpRaw !== undefined && trumpRaw !== null ? trumpRaw : pickParam(params, 'currentLevel');
  const baseIdleScore = Number.isFinite(Number(pickParam(params, 'baseIdleScore')))
    ? Number(pickParam(params, 'baseIdleScore'))
    : (Number.isFinite(Number(pickParam(params, 'idleScore'))) ? Number(pickParam(params, 'idleScore')) : 0);
  const handCounts = normalizeHandCountsArray(
    pickParam(params, 'handCounts') !== undefined ? pickParam(params, 'handCounts') : (belief ? belief.handCounts : null)
  );
  const bottomCountRaw = pickParam(params, 'bottomCount');
  const bottomCount = Number.isFinite(Number(bottomCountRaw)) ? Math.max(0, Math.floor(Number(bottomCountRaw))) : 6;
  const lastTrickMultRaw = pickParam(params, 'lastTrickMult');
  const lastTrickMult = Number.isFinite(Number(lastTrickMultRaw)) ? Number(lastTrickMultRaw) : LAST_TRICK_BOTTOM_MULT;
  const currentTrick = normalizeTrickInput(pickParam(params, 'currentTrick'));
  return { mySeat, bankerSeat, trumpSuit, trumpRank, baseIdleScore, handCounts, bottomCount, lastTrickMult, currentTrick };
}

function sampleWorldsForSolver(belief, ctx, worldCount, rng, bayesianEnabled) {
  const worlds = [];
  if (bayesianEnabled) {
    let weighted = null;
    try {
      weighted = sampleWeightedWorlds(belief, {
        count: worldCount,
        rng,
        mySeat: ctx.mySeat,
        bankerSeat: ctx.bankerSeat,
        handCounts: ctx.handCounts,
        bottomCount: ctx.bottomCount,
        bayesian: true
      });
    } catch (_e) {
      weighted = null;
    }
    if (Array.isArray(weighted) && weighted.length >= 2) {
      for (const entry of weighted) {
        worlds.push({
          hands: entry.worldHands,
          bottom: Array.isArray(entry.bottom) && entry.bottom.length > 0
            ? entry.bottom
            : (Array.isArray(entry.simBottom) ? entry.simBottom : []),
          weight: entry.weight
        });
      }
      return worlds;
    }
    weighted = null;
  }
  for (let w = 0; w < worldCount; w++) {
    let world = null;
    try {
      world = sampleWorldHands(belief, {
        mySeat: ctx.mySeat,
        bankerSeat: ctx.bankerSeat,
        handCounts: ctx.handCounts,
        bottomCount: ctx.bottomCount,
        rng
      });
    } catch (_e) {
      world = null;
    }
    if (!world) break;
    worlds.push({ hands: world.hands, bottom: Array.isArray(world.bottom) ? world.bottom : [], weight: 0 });
  }
  return worlds;
}

function solvePimc(rawParams = {}) {
  // 审计修复①：每次调用经 finally 记录统计；显式 enablePimc=false 不计入降级率
  const statInfo = { worldsAttempted: 0, worldsUsed: 0, nodeCapStops: 0, deadlineStops: 0 };
  const statState = { handLen: 0, record: false, solved: false };
  try {
    const params = rawParams || {};
    const hand = pickParam(params, 'hand') || pickParam(params, 'myHand') || (params.belief && params.belief.myHand) || [];
    if (Array.isArray(hand) && hand.length > 0) {
      statState.handLen = hand.length;
      statState.record = true;
    }
    const enablePimc = pickParam(params, 'enablePimc');
    if (enablePimc === false) {
      statState.record = false;
      return null;
    }
    if (!Array.isArray(hand) || hand.length === 0 || hand.length > PIMC_MAX_HAND) return null;
    const legalPlaysRaw = pickParam(params, 'legalPlays');
    if (!Array.isArray(legalPlaysRaw) || legalPlaysRaw.length < 2) return null;

    const enableBayesian = pickParam(params, 'enableBayesian');
    const enableEquivTt = pickParam(params, 'enableEquivTt');

    const lagMs = pickParam(params, 'eventLoopLagMs');
    const maxThinkMs = pickParam(params, 'maxThinkMs');
    const valve = computePimcValve(lagMs, maxThinkMs, hand.length);
    if (!valve) return null;

    const belief = params.belief;
    if (!belief) return null;
    const ctx = resolveSolverContext(params, belief);
    if (!Number.isInteger(ctx.mySeat) || ctx.mySeat < 0 || ctx.mySeat > 3) return null;
    if (!ctx.handCounts) return null;
    for (const p of ctx.currentTrick) {
      if (p.seat === ctx.mySeat) return null;
      if (ctx.handCounts[p.seat] + p.cards.length > ctx.handCounts[ctx.mySeat]) return null;
    }
    // 审计修复⑤：底牌公开（含大王）时闲家视角的已知抠底总分（配合 bottomCount=0 与公开底牌入池）
    const knownBottomRaw = pickParam(params, 'knownBottomPoints');
    const knownBottomPoints = Number.isFinite(Number(knownBottomRaw)) ? Math.max(0, Number(knownBottomRaw)) : null;
    const rngInput = pickParam(params, 'rng');
    const rng = typeof rngInput === 'function' ? rngInput : createDefaultRng({
      hand, mySeat: ctx.mySeat, bankerSeat: ctx.bankerSeat, trumpSuit: ctx.trumpSuit,
      trumpRank: ctx.trumpRank, baseIdleScore: ctx.baseIdleScore, currentTrick: ctx.currentTrick
    });

    const topCandidates = legalPlaysRaw.slice(0, PIMC_MAX_CANDIDATES).filter(x => x && Array.isArray(x.cards) && x.cards.length > 0);
    if (topCandidates.length < 2) return null;

    const bankerTeam = new Set();
    if (ctx.bankerSeat >= 0 && ctx.bankerSeat <= 3) {
      bankerTeam.add(ctx.bankerSeat);
      bankerTeam.add((ctx.bankerSeat + 2) % 4);
    }
    const rootIsBankerTeam = bankerTeam.has(ctx.mySeat);

    const worlds = sampleWorldsForSolver(belief, ctx, valve.W, rng, enableBayesian !== false);
    if (worlds.length < 2) return null;

    const startMs = Date.now();
    const deadline = startMs + valve.T_max;
    const perCandidate = topCandidates.map(() => []);
    const worldWeights = [];
    let worldsUsed = 0;
    const ttStats = { probes: 0, hits: 0 };

    const resolveTrick = (state, trickPlays) => {
      const winnerInfo = findTrickWinner(trickPlays, ctx.trumpSuit, ctx.trumpRank);
      const winnerSeat = winnerInfo.seat;
      const trickScore = playScore(trickPlays.reduce((all, p) => all.concat(p.cards), []));
      const idleWon = !bankerTeam.has(winnerSeat);
      return {
        idleDelta: state.idleDelta + (idleWon ? trickScore : 0),
        lastWinnerSeat: winnerSeat,
        rootIsBankerTeam: state.rootIsBankerTeam,
        bottomPoints: state.bottomPoints,
        lastTrickMult: state.lastTrickMult,
        bankerTeam: state.bankerTeam
      };
    };

    const terminalDelta = (state) => {
      const lastWinnerIsIdle = !state.bankerTeam.has(state.lastWinnerSeat);
      return state.idleDelta + (lastWinnerIsIdle ? state.bottomPoints * state.lastTrickMult : 0);
    };

    for (const worldEntry of worlds) {
      if (Date.now() - startMs >= valve.T_max) break;
      statInfo.worldsAttempted++;
      const worldHands = worldEntry.hands;
      if (!worldHands) continue;
      const bottomCards = Array.isArray(worldEntry.bottom) ? worldEntry.bottom : [];
      let bottomPoints = 0;
      for (const c of bottomCards) bottomPoints += getCardScore(c && c.value);
      if (knownBottomPoints !== null) bottomPoints = knownBottomPoints;

      const baseState = {
        idleDelta: 0,
        bottomPoints,
        lastTrickMult: ctx.lastTrickMult,
        lastWinnerSeat: -1,
        rootIsBankerTeam,
        bankerTeam
      };

      const aborted = { flag: false };
      const tt = enableEquivTt !== false ? createTranspositionTable() : null;
      const nodeCtx = { nodes: 0, maxNodes: valve.N_max, deadline, aborted, capCounted: false };
      const worldResults = [];
      let worldOk = true;

      const alphaBeta = (state, curHands, trick, turnSeat, alpha, beta) => {
        if (aborted.flag) return null;
        nodeCtx.nodes++;
        if ((nodeCtx.nodes & 31) === 0 && Date.now() >= nodeCtx.deadline) {
          aborted.flag = true;
          return null;
        }
        if (nodeCtx.nodes >= nodeCtx.maxNodes) {
          // 审计修复①：节点预算截断计数（每候选子树至多计 1 次）
          if (!nodeCtx.capCounted) {
            nodeCtx.capCounted = true;
            statInfo.nodeCapStops++;
          }
          return state.idleDelta;
        }
        if (remainingCardCount(curHands) === 0) return terminalDelta(state);
        const handArr = curHands[turnSeat];
        if (!handArr || handArr.length === 0) {
          if (remainingCardCount(curHands) === 0) return terminalDelta(state);
          return state.idleDelta;
        }

        let ttKeyStr = null;
        if (tt) {
          ttKeyStr = ttStateKey(curHands, trick, state, turnSeat, ctx.trumpSuit, ctx.trumpRank);
          ttStats.probes++;
          const hit = tt.get(ttKeyStr);
          if (hit) {
            ttStats.hits++;
            if (hit.flag === TT_FLAG.EXACT) return hit.value;
            if (hit.flag === TT_FLAG.LOWER && hit.value >= beta) return hit.value;
            if (hit.flag === TT_FLAG.UPPER && hit.value <= alpha) return hit.value;
          }
        }

        let actions = generateLegalPlays(handArr, trick, ctx.trumpSuit, ctx.trumpRank, TOP_BRANCH);
        if (actions.length === 0) return state.idleDelta;
        if (enableEquivTt !== false) {
          actions = pruneEquivalentMoves(actions, {
            hands: curHands,
            mySeat: turnSeat,
            currentTrick: trick,
            hand: handArr
          }, { trumpSuit: ctx.trumpSuit, trumpRank: ctx.trumpRank });
          if (actions.length === 0) return state.idleDelta;
        }

        const isRootTeam = (seat) => {
          const onBanker = state.bankerTeam.has(seat);
          return state.rootIsBankerTeam ? onBanker : !onBanker;
        };
        const isMax = isRootTeam(turnSeat);
        const alphaOrig = alpha;
        const betaOrig = beta;
        let best = isMax ? -Infinity : Infinity;
        let bestMoveIdx = -1;
        for (let actIdx = 0; actIdx < actions.length; actIdx++) {
          const action = actions[actIdx];
          const handSnapshot = handArr.slice();
          for (const card of action) {
            let idx = handArr.indexOf(card);
            if (idx === -1 && card && card.id) idx = handArr.findIndex(c => c && c.id === card.id);
            if (idx >= 0) handArr.splice(idx, 1);
          }
          const baseTrickLength = trick.length;
          trick.push({ seat: turnSeat, cards: action });
          let val;
          if (trick.length === 4) {
            const fullTrick = trick.slice();
            const nextState = resolveTrick(state, fullTrick);
            if (remainingCardCount(curHands) === 0) {
              val = terminalDelta(nextState);
            } else {
              trick.length = 0;
              val = alphaBeta(nextState, curHands, trick, nextState.lastWinnerSeat, alpha, beta);
            }
            trick.length = 0;
            for (let i = 0; i < baseTrickLength; i++) trick.push(fullTrick[i]);
          } else {
            val = alphaBeta(state, curHands, trick, (turnSeat + 1) % 4, alpha, beta);
            trick.length = baseTrickLength;
          }
          handArr.length = 0;
          for (const c of handSnapshot) handArr.push(c);
          if (val === null || aborted.flag) return null;
          if (isMax) {
            if (val > best) {
              best = val;
              bestMoveIdx = actIdx;
            }
            if (best > alpha) alpha = best;
            if (alpha >= beta) break;
          } else {
            if (val < best) {
              best = val;
              bestMoveIdx = actIdx;
            }
            if (best < beta) beta = best;
            if (alpha >= beta) break;
          }
        }
        if (best === -Infinity || best === Infinity) return state.idleDelta;
        if (tt && ttKeyStr && !aborted.flag) {
          const flag = best <= alphaOrig ? TT_FLAG.UPPER : (best >= betaOrig ? TT_FLAG.LOWER : TT_FLAG.EXACT);
          tt.set(ttKeyStr, { exactDeltaIdlePoints: best, flag, bestMoveIdx });
        }
        return best;
      };

      for (let ci = 0; ci < topCandidates.length; ci++) {
        if (Date.now() >= deadline) {
          worldOk = false;
          aborted.flag = true;
          break;
        }
        nodeCtx.capCounted = false;
        const chosenCards = topCandidates[ci].cards;
        const hands = {
          0: [...(worldHands[0] || [])],
          1: [...(worldHands[1] || [])],
          2: [...(worldHands[2] || [])],
          3: [...(worldHands[3] || [])]
        };
        hands[ctx.mySeat] = removeCards(hands[ctx.mySeat], chosenCards);
        const trick1 = ctx.currentTrick.map(p => ({ seat: p.seat, cards: p.cards })).concat([{ seat: ctx.mySeat, cards: chosenCards }]);

        let rootValue;
        if (trick1.length === 4) {
          const nextState = resolveTrick(baseState, trick1);
          rootValue = remainingCardCount(hands) === 0
            ? terminalDelta(nextState)
            : alphaBeta(nextState, hands, [], nextState.lastWinnerSeat, -Infinity, Infinity);
        } else {
          rootValue = alphaBeta(baseState, hands, trick1, (ctx.mySeat + 1) % 4, -Infinity, Infinity);
        }
        if (rootValue === null || aborted.flag || !Number.isFinite(rootValue)) {
          worldOk = false;
          aborted.flag = true;
          break;
        }
        const idleUtility = solvedUtilityFromDelta(rootValue, ctx.baseIdleScore);
        const u = rootIsBankerTeam ? -idleUtility : idleUtility;
        worldResults.push({ u, delta: rootValue });
      }

      if (!worldOk) {
        statInfo.deadlineStops++;
        break;
      }
      worldsUsed++;
      worldWeights.push(worldEntry.weight);
      for (let ci = 0; ci < topCandidates.length; ci++) perCandidate[ci].push(worldResults[ci]);
    }

    if (worldsUsed < 2) return null;

    statState.solved = true;
    statInfo.worldsUsed = worldsUsed;
    const stats = aggregateRobustScores(perCandidate, topCandidates, worldWeights, worldsUsed);
    const ranked = stats.slice().sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.heuristicUtility !== a.heuristicUtility) return b.heuristicUtility - a.heuristicUtility;
      return a.originalIndex - b.originalIndex;
    });
    const chosen = pickRobustChoice(ranked);

    return {
      chosen: chosen.item,
      chosenCards: chosen.cards,
      chosenIndex: chosen.originalIndex,
      chosenStats: chosen,
      candidates: ranked,
      worldsUsed,
      elapsedMs: Date.now() - startMs,
      valve,
      tt: ttStats,
      bayesianWorlds: enableBayesian !== false
    };
  } catch (_e) {
    return null;
  } finally {
    if (statState.record) recordPimcCall(statState.handLen, statState.solved, statInfo);
  }
}

// ---------- 中局 2-Trick 截断 PIMC（Stage 91 Task 3 第 5 条）----------

function greedyPlayScore(cards, trick, trumpSuit, trumpRank) {
  const waste = playScore(cards) * 10 + playPower(cards, trumpSuit, trumpRank) * 0.01;
  if (!Array.isArray(trick) || trick.length === 0) return -waste;
  return beatsWinner(cards, trick, trumpSuit, trumpRank) ? 1000 - waste : -waste;
}

/**
 * 每世界向下模拟 2 整墩（当前未完墩 + 下 1 墩）；根节点为候选动作，其余节点轻量贪心（每家 Top 2 候选取最优）。
 * 返回 { myCampNet, idleCampNet, terminal, lastWinnerSeat, nextLeader, handsRemaining }；模拟失败返回 null。
 */
function simulateMidTwoTricks(worldHands, currentTrick, mySeat, candidateCards, ctx) {
  const { trumpSuit, trumpRank, bankerTeam } = ctx;
  const hands = {
    0: [...(worldHands[0] || [])],
    1: [...(worldHands[1] || [])],
    2: [...(worldHands[2] || [])],
    3: [...(worldHands[3] || [])]
  };
  if (hands[mySeat] && hands[mySeat].length > 0 && candidateCards.length > hands[mySeat].length) return null;
  hands[mySeat] = removeCards(hands[mySeat] || [], candidateCards);
  const rootIsBanker = bankerTeam.has(mySeat);
  let myCampNet = 0;
  let idleCampNet = 0;
  const resolve = (trickPlays) => {
    const winner = findTrickWinner(trickPlays, trumpSuit, trumpRank);
    if (!winner) return -1;
    const pts = playScore(trickPlays.reduce((all, p) => all.concat(p.cards), []));
    const winnerIsIdle = !bankerTeam.has(winner.seat);
    if (winnerIsIdle) idleCampNet += pts;
    const myCampWon = bankerTeam.has(winner.seat) === rootIsBanker;
    myCampNet += myCampWon ? pts : -pts;
    return winner.seat;
  };
  const greedyPlay = (handArr, trick) => {
    if (!handArr || handArr.length === 0) return null;
    const acts = generateLegalPlays(handArr, trick, trumpSuit, trumpRank, MID_PIMC.GREEDY_TOP + 4);
    if (acts.length === 0) return null;
    const ranked = acts
      .map(a => ({ a, s: greedyPlayScore(a, trick, trumpSuit, trumpRank) }))
      .sort((x, y) => y.s - x.s || x.a.length - y.a.length)
      .slice(0, MID_PIMC.GREEDY_TOP);
    return ranked.length > 0 ? ranked[0].a : null;
  };
  const playOutTrick = (trick, turn) => {
    const plays = trick;
    let cur = turn;
    let guard = 0;
    while (plays.length < 4 && remainingCardCount(hands) > 0 && guard < 8) {
      guard++;
      const choice = greedyPlay(hands[cur], plays);
      if (!choice) break;
      removeCardsInPlace(hands[cur], choice);
      plays.push({ seat: cur, cards: choice });
      cur = (cur + 1) % 4;
    }
    return plays;
  };

  let trick = currentTrick.map(p => ({ seat: p.seat, cards: p.cards })).concat([{ seat: mySeat, cards: candidateCards }]);
  if (trick.length > 4) return null;
  let nextLeader = -1;
  if (trick.length === 4) {
    nextLeader = resolve(trick);
    if (nextLeader < 0) return null;
  } else {
    const completed = playOutTrick(trick, (mySeat + 1) % 4);
    if (completed.length < 4) {
      return { myCampNet, idleCampNet, terminal: false, complete: false, nextLeader: -1, handsRemaining: hands };
    }
    nextLeader = resolve(completed);
    if (nextLeader < 0) return null;
  }

  if (remainingCardCount(hands) === 0) {
    return { myCampNet, idleCampNet, terminal: true, lastWinnerSeat: nextLeader, nextLeader: -1, handsRemaining: hands };
  }
  const trick2 = [];
  const completed2 = playOutTrick(trick2, nextLeader);
  if (completed2.length < 4) {
    return { myCampNet, idleCampNet, terminal: false, complete: false, nextLeader, handsRemaining: hands };
  }
  const w2 = resolve(completed2);
  if (w2 < 0) return null;
  if (remainingCardCount(hands) === 0) {
    return { myCampNet, idleCampNet, terminal: true, lastWinnerSeat: w2, nextLeader: -1, handsRemaining: hands };
  }
  return { myCampNet, idleCampNet, terminal: false, complete: true, nextLeader: w2, handsRemaining: hands };
}

// 内置线性静态估值占位（value-net 未就绪 / 维度不符时回退）：主牌力量 + 大主控制 + 先手
function linearStaticSituation(myRemaining, ctx) {
  let trumpCount = 0;
  let masterCount = 0;
  for (const c of myRemaining) {
    if (!c) continue;
    if (getEffSuit(c, ctx.trumpSuit, ctx.trumpRank) === 'TRUMP') {
      trumpCount++;
      if (getCardPower(c, ctx.trumpSuit, ctx.trumpRank) >= 7000) masterCount++;
    }
  }
  const trumpTerm = Math.min(1, trumpCount / 8) * 30;
  const masterTerm = Math.min(4, masterCount) * 14;
  const leadTerm = ctx.leadsNext ? 8 : 0;
  return trumpTerm + masterTerm + leadTerm;
}

function evaluateMidLeaf(sim, mySeat, ctx) {
  const sign = ctx.rootIsBankerTeam ? -1 : 1;
  const campNet = sign * sim.myCampNet;
  const myRemaining = sim.handsRemaining && Array.isArray(sim.handsRemaining[mySeat]) ? sim.handsRemaining[mySeat] : [];
  const leadsNext = sim.nextLeader >= 0 && (ctx.bankerTeam.has(sim.nextLeader) === ctx.rootIsBankerTeam);
  const linearCtx = {
    trumpSuit: ctx.trumpSuit,
    trumpRank: ctx.trumpRank,
    leadsNext
  };
  let situationScore = linearStaticSituation(myRemaining, linearCtx);
  if (ctx.valueModel) {
    try {
      const base = ctx.leafBase || {};
      const idleScoreAfter = ctx.baseIdleScore + (sim.idleCampNet || 0);
      let ownMaster = 0;
      for (const c of myRemaining) {
        if (c && (c.jokerType || c.value === ctx.trumpRank || c.value === '2')) ownMaster++;
      }
      const bottomSafety = Math.max(0, Math.min(1,
        0.25 + 0.2 * Math.min(2, ownMaster) + 0.25 * Math.min(2, base.bottomBigJokers || 0)
        + (idleScoreAfter < 120 ? 0.2 : -0.1) + ((base.remainingUnknownTrumps || 0) === 0 ? 0.15 : 0)));
      const feats = valueNet.extractStateFeatures({
        hand: myRemaining,
        trumpSuit: ctx.trumpSuit,
        currentLevel: ctx.trumpRank,
        isBankerTeam: ctx.rootIsBankerTeam ? 1 : 0,
        idleScore: idleScoreAfter,
        remainingOutsideScore: base.outsidePoints || 0,
        bottomBigJokers: base.bottomBigJokers || 0,
        knownVoidOppCount: base.enemyVoidCount || 0,
        isNextLeaderMyTeam: leadsNext ? 1 : 0,
        playedTricks: Math.min(39, (base.playedTricksBase || 0) + 2),
        partnerVoidCount: base.partnerVoidCount || 0,
        enemyDeclinedRuffSum: base.enemyDeclinedRuffSum || 0,
        remainingUnknownTrumps: base.remainingUnknownTrumps || 0,
        enemyAvgTrumpEst: base.enemyAvgTrumpEst || 0,
        knownBottomPoints: base.knownBottomPoints || 0,
        bottomSafety,
        isBankerSeat: mySeat === ctx.bankerSeat ? 1 : 0,
        isPairLeadThreat: 0,
        belief: ctx.belief || null
      });
      const v = valueNet.predictValue(feats, ctx.valueModel);
      if (Number.isFinite(v)) situationScore = v;
    } catch (_e) {
      // value-net 异常时保持线性静态估值
    }
  }
  // 已落袋 2 墩净分（1 分 ≈ 1.1 价值网单位，与 settlement 10 分=1 级=11 单位对齐）
  return situationScore + campNet * 1.1;
}

// 中局叶子公共特征基（只由合法可见 belief 推导，无上帝视角）
function buildMidLeafBase(belief, ctx) {
  const mySeat = ctx.mySeat;
  const partnerSeat = (mySeat + 2) % 4;
  let partnerVoidCount = 0;
  let enemyVoidCount = 0;
  if (belief && belief.voidSuits) {
    for (let s = 0; s < 4; s++) {
      if (s === mySeat) continue;
      const n = belief.voidSuits[s] ? belief.voidSuits[s].size : 0;
      if (s === partnerSeat) partnerVoidCount += n;
      else enemyVoidCount += n;
    }
  }
  let enemyDeclinedRuffSum = 0;
  if (belief && belief.behaviorCues && belief.behaviorCues.declinedRuffCount) {
    const dr = belief.behaviorCues.declinedRuffCount;
    for (let s = 0; s < 4; s++) {
      if (s === mySeat || s === partnerSeat) continue;
      enemyDeclinedRuffSum += Number(dr[s]) || 0;
    }
  }
  let remainingUnknownTrumps = 0;
  if (belief && belief.remainingPool) {
    remainingUnknownTrumps = countRemainingInEffectiveSuit(belief, 'TRUMP', ctx.trumpSuit, ctx.trumpRank);
  }
  const hc = belief && Array.isArray(belief.handCounts) ? belief.handCounts : [0, 0, 0, 0];
  let unknownHandTotal = 0;
  let enemyHandTotal = 0;
  for (let s = 0; s < 4; s++) {
    if (s === mySeat) continue;
    unknownHandTotal += hc[s] || 0;
    if (s !== partnerSeat) enemyHandTotal += hc[s] || 0;
  }
  const enemyAvgTrumpEst = unknownHandTotal > 0 ? remainingUnknownTrumps * (enemyHandTotal / unknownHandTotal) * 0.5 : 0;
  let outsidePoints = 0;
  if (belief && belief.remainingPool) {
    const entries = belief.remainingPool instanceof Map
      ? Array.from(belief.remainingPool.entries())
      : Object.entries(belief.remainingPool);
    for (const [k, cnt] of entries) {
      if (!cnt) continue;
      outsidePoints += getCardScore(String(k).split('|')[1]) * cnt;
    }
  }
  let knownBottomPoints = 0;
  let bottomBigJokers = 0;
  if (mySeat === ctx.bankerSeat && belief && Array.isArray(belief.bottomCards)) {
    for (const c of belief.bottomCards) {
      knownBottomPoints += getCardScore(c && c.value);
      if (c && c.jokerType === 'big') bottomBigJokers++;
    }
  } else if (belief && belief.publicBottom) {
    knownBottomPoints = belief.publicBottomPoints || 0;
  }
  const playedTricksBase = belief && Number.isFinite(Number(belief.tricksAnalyzed)) ? Number(belief.tricksAnalyzed) : 0;
  return {
    partnerVoidCount,
    enemyVoidCount,
    enemyDeclinedRuffSum,
    remainingUnknownTrumps,
    enemyAvgTrumpEst,
    outsidePoints,
    knownBottomPoints,
    bottomBigJokers,
    playedTricksBase
  };
}

/**
 * 中局 2-Trick 截断加权 PIMC：触发 9<=hand.length<=16 && legalPlays>=2 && enableMidPimc!==false && eventLoopLagMs<30ms。
 * Top K=4、W=6、T_max=45ms；叶子调 value-net.js 评估剩余局势分 + 已落袋 2 墩净分；
 * value-net 未就绪/维度不符时回退内置线性静态估值；RobustScore 跨世界聚合输出最优动作。
 */
function solveMidPimc(rawParams = {}) {
  try {
    const params = rawParams || {};
    if (pickParam(params, 'enableMidPimc') === false) return null;
    const hand = pickParam(params, 'hand') || pickParam(params, 'myHand') || (params.belief && params.belief.myHand) || [];
    if (!Array.isArray(hand) || hand.length < MID_PIMC.HAND_MIN || hand.length > MID_PIMC.HAND_MAX) return null;
    const legalPlaysRaw = pickParam(params, 'legalPlays');
    if (!Array.isArray(legalPlaysRaw) || legalPlaysRaw.length < 2) return null;
    const lagRaw = Number(pickParam(params, 'eventLoopLagMs'));
    if (Number.isFinite(lagRaw) && lagRaw >= 30) return null;

    const belief = params.belief;
    if (!belief) return null;
    const ctx = resolveSolverContext(params, belief);
    if (!Number.isInteger(ctx.mySeat) || ctx.mySeat < 0 || ctx.mySeat > 3) return null;
    if (!ctx.handCounts) return null;
    if (ctx.currentTrick.length >= 4) return null;
    for (const p of ctx.currentTrick) {
      if (p.seat === ctx.mySeat) return null;
      if (ctx.handCounts[p.seat] + p.cards.length > ctx.handCounts[ctx.mySeat]) return null;
    }
    const rngInput = pickParam(params, 'rng');
    const rng = typeof rngInput === 'function'
      ? rngInput
      : createDefaultRng({
        hand, mySeat: ctx.mySeat, bankerSeat: ctx.bankerSeat, trumpSuit: ctx.trumpSuit,
        trumpRank: ctx.trumpRank, baseIdleScore: ctx.baseIdleScore, currentTrick: ctx.currentTrick, rngTag: 'mid'
      });

    const topCandidates = legalPlaysRaw
      .filter(x => x && Array.isArray(x.cards) && x.cards.length > 0)
      .slice(0, MID_PIMC.TOP_K);
    if (topCandidates.length < 2) return null;

    const bankerTeam = new Set();
    if (ctx.bankerSeat >= 0 && ctx.bankerSeat <= 3) {
      bankerTeam.add(ctx.bankerSeat);
      bankerTeam.add((ctx.bankerSeat + 2) % 4);
    }
    const rootIsBankerTeam = bankerTeam.has(ctx.mySeat);

    let valueModel = null;
    if (pickParam(params, 'valueNet') !== false) {
      try {
        valueModel = valueNet.loadValueModel();
      } catch (_e) {
        valueModel = null;
      }
    }

    const enableBayesian = pickParam(params, 'enableBayesian');
    const worlds = sampleWorldsForSolver(belief, ctx, MID_PIMC.W, rng, enableBayesian !== false);
    if (worlds.length < 2) return null;

    const startMs = Date.now();
    const deadline = startMs + MID_PIMC.T_MAX;
    const perCandidate = topCandidates.map(() => []);
    const worldWeights = [];
    let worldsUsed = 0;
    const leafCtx = {
      trumpSuit: ctx.trumpSuit,
      trumpRank: ctx.trumpRank,
      baseIdleScore: ctx.baseIdleScore,
      bankerTeam,
      rootIsBankerTeam,
      bankerSeat: ctx.bankerSeat,
      valueModel,
      belief,
      leafBase: buildMidLeafBase(belief, ctx)
    };

    for (const worldEntry of worlds) {
      if (Date.now() - startMs >= MID_PIMC.T_MAX) break;
      const worldHands = worldEntry.hands;
      if (!worldHands) continue;
      const results = [];
      let worldOk = true;
      for (let ci = 0; ci < topCandidates.length; ci++) {
        if (Date.now() >= deadline) {
          worldOk = false;
          break;
        }
        const sim = simulateMidTwoTricks(worldHands, ctx.currentTrick, ctx.mySeat, topCandidates[ci].cards, {
          trumpSuit: ctx.trumpSuit,
          trumpRank: ctx.trumpRank,
          bankerTeam
        });
        if (!sim) {
          worldOk = false;
          break;
        }
        results.push({ u: evaluateMidLeaf(sim, ctx.mySeat, leafCtx), delta: sim.myCampNet });
      }
      if (!worldOk) break;
      worldsUsed++;
      worldWeights.push(worldEntry.weight);
      for (let ci = 0; ci < topCandidates.length; ci++) perCandidate[ci].push(results[ci]);
    }

    if (worldsUsed < 2) return null;

    const stats = aggregateRobustScores(perCandidate, topCandidates, worldWeights, worldsUsed);
    const ranked = stats.slice().sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.heuristicUtility !== a.heuristicUtility) return b.heuristicUtility - a.heuristicUtility;
      return a.originalIndex - b.originalIndex;
    });
    const chosen = pickRobustChoice(ranked);

    return {
      chosen: chosen.item,
      chosenCards: chosen.cards,
      chosenIndex: chosen.originalIndex,
      chosenStats: chosen,
      candidates: ranked,
      worldsUsed,
      elapsedMs: Date.now() - startMs,
      valve: { W: MID_PIMC.W, T_max: MID_PIMC.T_MAX, TOP_K: MID_PIMC.TOP_K, level: 'mid' },
      valueNetUsed: !!valueModel,
      bayesianWorlds: enableBayesian !== false
    };
  } catch (_e) {
    return null;
  }
}

module.exports = {
  solvePimc,
  solveMidPimc,
  computePimcValve,
  pruneEquivalentMoves,
  createTranspositionTable,
  ttStateKey,
  cvarLowerTail,
  getPimcRuntimeStats,
  resetPimcRuntimeStats,
  tierDelta,
  TIER_THRESHOLDS,
  LAST_TRICK_BOTTOM_MULT,
  TOP_BRANCH,
  PIMC_MAX_CANDIDATES,
  PIMC_MAX_HAND,
  MID_PIMC,
  TT_FLAG,
  findTrickWinner,
  generateLegalPlays
};
