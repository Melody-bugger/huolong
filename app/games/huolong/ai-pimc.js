/**
 * 攉龙残局 PIMC（约束信念世界采样 + 3 分支 Alpha-Beta）
 * 纯模块：无 DOM、无全局随机副作用（rng 可注入，默认确定性种子）。
 * 触发：myHand.length <= 6 && legalPlays.length >= 2 && enablePimc !== false。
 */
const {
  getCardScore,
  getCardPower,
  getPlayType
} = require('./rules');
const {
  getEffSuit,
  normalizeCard,
  sampleWorldHands
} = require('./ai-belief');

// 常量来源：docs/plan.md Stage90 Task4（TOP_BRANCH=3 / 候选 TopK=5 / 残局手数<=6）
const TOP_BRANCH = 3;
const PIMC_MAX_CANDIDATES = 5;
const PIMC_MAX_HAND = 6;
// settlement.js 当前抠底按底牌分原值计入（无 2/4/8 倍率），故 lastTrickMult 固定为 1
const LAST_TRICK_BOTTOM_MULT = 1;
// settlement.js 未导出 thresholds 常量；沿用 Task3 阶梯 [0,40,80,120,160,200] 并补 300（闲家打通线）
const TIER_THRESHOLDS = Object.freeze([0, 40, 80, 120, 160, 200, 300]);

/**
 * 两级降级阀 + 调用方 maxThinkMs 预算收紧：
 * 基础档（lag<30）W=12/T_max=60ms/N_max=2500；轻度档（30<=lag<80）W=4/T_max=20ms/N_max=800；lag>=80 返回 null。
 * 若传入 maxThinkMs（线上 VIP 18ms / 机器人 8ms 等），T_max=min(base.T_max, maxThinkMs)，
 * 并按预算限制世界数：<=8ms → W<=2，<=18ms → W<=4，<=30ms → W<=6；预算<=0 直接返回 null。
 * 世界数不足 2 时 solvePimc 返回 null，由调用方回退旧残局逻辑，确保不超预算。
 */
function computePimcValve(lagMs, maxThinkMs) {
  const lag = Number.isFinite(Number(lagMs)) ? Math.max(0, Number(lagMs)) : 0;
  let base;
  if (lag < 30) base = { W: 12, T_max: 60, N_max: 2500, level: 0 };
  else if (lag < 80) base = { W: 4, T_max: 20, N_max: 800, level: 1 };
  else return null;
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

function removeCards(hand, cards) {
  const out = hand.slice();
  for (const card of cards) {
    let idx = out.indexOf(card);
    if (idx === -1 && card && card.id) idx = out.findIndex(c => c && c.id === card.id);
    if (idx >= 0) out.splice(idx, 1);
  }
  return out;
}

function remainingCardCount(hands) {
  let total = 0;
  for (let s = 0; s < 4; s++) total += (hands[s] || []).length;
  return total;
}

function solvedUtility(finalIdle, baseIdleScore, rootIsBankerTeam) {
  const uIdle = tierDelta(finalIdle) * 50 + (finalIdle - baseIdleScore) * 0.5;
  return rootIsBankerTeam ? -uIdle : uIdle;
}

function createDefaultRng(params) {
  const hand = params.hand || (params.belief && params.belief.myHand) || [];
  const trick = params.currentTrick || [];
  let seedStr = `${params.mySeat}|${params.bankerSeat}|${params.trumpSuit}|${params.trumpRank}|${params.baseIdleScore}`;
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

function solvePimc(rawParams = {}) {
  try {
    const params = rawParams || {};
    const enablePimc = pickParam(params, 'enablePimc');
    if (enablePimc === false) return null;
    const hand = pickParam(params, 'hand') || pickParam(params, 'myHand') || (params.belief && params.belief.myHand) || [];
    if (!Array.isArray(hand) || hand.length === 0 || hand.length > PIMC_MAX_HAND) return null;
    const legalPlaysRaw = pickParam(params, 'legalPlays');
    if (!Array.isArray(legalPlaysRaw) || legalPlaysRaw.length < 2) return null;

    const lagMs = pickParam(params, 'eventLoopLagMs');
    const maxThinkMs = pickParam(params, 'maxThinkMs');
    const valve = computePimcValve(lagMs, maxThinkMs);
    if (!valve) return null;

    const mySeat = Number(pickParam(params, 'mySeat'));
    const bankerRaw = pickParam(params, 'bankerSeat');
    const bankerSeat = Number.isFinite(Number(bankerRaw)) ? Number(bankerRaw) : -1;
    const trumpSuit = pickParam(params, 'trumpSuit');
    const trumpRaw = pickParam(params, 'trumpRank');
    const trumpRank = trumpRaw !== undefined && trumpRaw !== null ? trumpRaw : pickParam(params, 'currentLevel');
    const baseIdleScore = Number.isFinite(Number(pickParam(params, 'baseIdleScore')))
      ? Number(pickParam(params, 'baseIdleScore'))
      : (Number.isFinite(Number(pickParam(params, 'idleScore'))) ? Number(pickParam(params, 'idleScore')) : 0);
    const belief = params.belief;
    if (!belief) return null;
    if (!Number.isInteger(mySeat) || mySeat < 0 || mySeat > 3) return null;

    const handCounts = normalizeHandCountsArray(
      pickParam(params, 'handCounts') !== undefined ? pickParam(params, 'handCounts') : belief.handCounts
    );
    if (!handCounts) return null;
    const bottomCountRaw = pickParam(params, 'bottomCount');
    const bottomCount = Number.isFinite(Number(bottomCountRaw)) ? Math.max(0, Math.floor(Number(bottomCountRaw))) : 6;
    const lastTrickMultRaw = pickParam(params, 'lastTrickMult');
    const lastTrickMult = Number.isFinite(Number(lastTrickMultRaw)) ? Number(lastTrickMultRaw) : LAST_TRICK_BOTTOM_MULT;
    const currentTrick = normalizeTrickInput(pickParam(params, 'currentTrick'));
    for (const p of currentTrick) {
      if (p.seat === mySeat) return null;
      if (handCounts[p.seat] + p.cards.length > handCounts[mySeat]) return null;
    }
    const rngInput = pickParam(params, 'rng');
    const rng = typeof rngInput === 'function' ? rngInput : createDefaultRng({
      hand, mySeat, bankerSeat, trumpSuit, trumpRank, baseIdleScore, currentTrick
    });

    const topCandidates = legalPlaysRaw.slice(0, PIMC_MAX_CANDIDATES).filter(x => x && Array.isArray(x.cards) && x.cards.length > 0);
    if (topCandidates.length < 2) return null;

    const bankerTeam = new Set();
    if (bankerSeat >= 0 && bankerSeat <= 3) {
      bankerTeam.add(bankerSeat);
      bankerTeam.add((bankerSeat + 2) % 4);
    }
    const rootIsBankerTeam = bankerTeam.has(mySeat);

    const startMs = Date.now();
    const deadline = startMs + valve.T_max;
    const accum = topCandidates.map(() => ({ sum: 0, sumSq: 0, count: 0 }));
    let worldsUsed = 0;

    for (let w = 0; w < valve.W; w++) {
      if (Date.now() - startMs >= valve.T_max) break;
      let world;
      try {
        world = sampleWorldHands(belief, {
          mySeat,
          bankerSeat,
          handCounts,
          bottomCount,
          rng
        });
      } catch (_e) {
        world = null;
      }
      if (!world) break;

      const bottomCards = Array.isArray(world.bottom) ? world.bottom : [];
      let bottomPoints = 0;
      for (const c of bottomCards) bottomPoints += getCardScore(c && c.value);

      const baseState = {
        rootIsBankerTeam,
        baseIdleScore,
        idleScore: baseIdleScore,
        bottomPoints,
        lastTrickMult,
        lastWinnerSeat: -1,
        bankerTeam
      };

      const aborted = { flag: false };
      const worldScores = [];
      let worldOk = true;

      for (let ci = 0; ci < topCandidates.length; ci++) {
        if (Date.now() >= deadline) {
          worldOk = false;
          aborted.flag = true;
          break;
        }
        const chosenCards = topCandidates[ci].cards;
        const hands = {
          0: [...(world.hands[0] || [])],
          1: [...(world.hands[1] || [])],
          2: [...(world.hands[2] || [])],
          3: [...(world.hands[3] || [])]
        };
        hands[mySeat] = removeCards(hands[mySeat], chosenCards);
        const trick1 = currentTrick.map(p => ({ seat: p.seat, cards: p.cards })).concat([{ seat: mySeat, cards: chosenCards }]);

        const nodeCtx = { nodes: 0, maxNodes: valve.N_max, deadline, aborted };

        const staticEstimate = (state) => solvedUtility(state.idleScore, state.baseIdleScore, state.rootIsBankerTeam);

        const terminalUtility = (state) => {
          const lastWinnerIsIdle = !state.bankerTeam.has(state.lastWinnerSeat);
          const finalIdle = state.idleScore + (lastWinnerIsIdle ? state.bottomPoints * state.lastTrickMult : 0);
          return solvedUtility(finalIdle, state.baseIdleScore, state.rootIsBankerTeam);
        };

        const resolveTrick = (state, trickPlays) => {
          const winnerInfo = findTrickWinner(trickPlays, trumpSuit, trumpRank);
          const winnerSeat = winnerInfo.seat;
          const trickScore = playScore(trickPlays.reduce((all, p) => all.concat(p.cards), []));
          const newIdle = state.idleScore + (state.bankerTeam.has(winnerSeat) ? 0 : trickScore);
          return {
            idleScore: newIdle,
            lastWinnerSeat: winnerSeat,
            rootIsBankerTeam: state.rootIsBankerTeam,
            baseIdleScore: state.baseIdleScore,
            bottomPoints: state.bottomPoints,
            lastTrickMult: state.lastTrickMult,
            bankerTeam: state.bankerTeam
          };
        };

        const alphaBeta = (state, curHands, trick, turnSeat, alpha, beta) => {
          if (aborted.flag) return null;
          nodeCtx.nodes++;
          if ((nodeCtx.nodes & 31) === 0 && Date.now() >= nodeCtx.deadline) {
            aborted.flag = true;
            return null;
          }
          if (nodeCtx.nodes >= nodeCtx.maxNodes) return staticEstimate(state);
          if (remainingCardCount(curHands) === 0) return terminalUtility(state);
          const handArr = curHands[turnSeat];
          if (!handArr || handArr.length === 0) {
            // 极端不同步：跳过该座位
            if (remainingCardCount(curHands) === 0) return terminalUtility(state);
            return staticEstimate(state);
          }
          const actions = generateLegalPlays(handArr, trick, trumpSuit, trumpRank, TOP_BRANCH);
          if (actions.length === 0) return staticEstimate(state);

          const isRootTeam = (seat) => {
            const onBanker = state.bankerTeam.has(seat);
            return state.rootIsBankerTeam ? onBanker : !onBanker;
          };
          const isMax = isRootTeam(turnSeat);

          let best = isMax ? -Infinity : Infinity;
          for (const action of actions) {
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
                val = terminalUtility(nextState);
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
              if (val > best) best = val;
              if (best > alpha) alpha = best;
              if (alpha >= beta) break;
            } else {
              if (val < best) best = val;
              if (best < beta) beta = best;
              if (alpha >= beta) break;
            }
          }
          return best === -Infinity || best === Infinity ? staticEstimate(state) : best;
        };

        let rootValue;
        if (trick1.length === 4) {
          const nextState = resolveTrick(baseState, trick1);
          if (remainingCardCount(hands) === 0) rootValue = terminalUtility(nextState);
          else rootValue = alphaBeta(nextState, hands, [], nextState.lastWinnerSeat, -Infinity, Infinity);
        } else {
          rootValue = alphaBeta(baseState, hands, trick1, (mySeat + 1) % 4, -Infinity, Infinity);
        }
        if (rootValue === null || aborted.flag || !Number.isFinite(rootValue)) {
          worldOk = false;
          aborted.flag = true;
          break;
        }
        worldScores.push(rootValue);
      }

      if (!worldOk) break;
      worldsUsed++;
      for (let ci = 0; ci < topCandidates.length; ci++) {
        const v = worldScores[ci];
        accum[ci].sum += v;
        accum[ci].sumSq += v * v;
        accum[ci].count++;
      }
    }

    if (worldsUsed < 2) return null;

    const stats = topCandidates.map((item, i) => {
      const a = accum[i];
      const mean = a.count > 0 ? a.sum / a.count : 0;
      const variance = a.count > 0 ? Math.max(0, a.sumSq / a.count - mean * mean) : 0;
      const sd = Math.sqrt(variance);
      const score = mean - 0.15 * sd;
      return {
        item,
        cards: item.cards,
        mean,
        sd,
        score,
        count: a.count,
        originalIndex: i,
        heuristicUtility: Number.isFinite(Number(item.utility)) ? Number(item.utility) : -Infinity
      };
    });

    const ranked = stats.slice().sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.heuristicUtility !== a.heuristicUtility) return b.heuristicUtility - a.heuristicUtility;
      return a.originalIndex - b.originalIndex;
    });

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

    return {
      chosen: chosen.item,
      chosenCards: chosen.cards,
      chosenIndex: chosen.originalIndex,
      chosenStats: chosen,
      candidates: ranked,
      worldsUsed,
      elapsedMs: Date.now() - startMs,
      valve
    };
  } catch (_e) {
    return null;
  }
}

module.exports = {
  solvePimc,
  computePimcValve,
  tierDelta,
  TIER_THRESHOLDS,
  LAST_TRICK_BOTTOM_MULT,
  TOP_BRANCH,
  PIMC_MAX_CANDIDATES,
  findTrickWinner,
  generateLegalPlays
};
