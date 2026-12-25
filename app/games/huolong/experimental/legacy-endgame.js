// 攉龙 AI 旧版单世界残局降级路径（Stage 93 从 hint-ai.js 原样搬移，不改逻辑）
'use strict';
const {
  isMainCard,
  getCardScore,
  getCardPower
} = require('../rules');
const { LAST_TRICK_BOTTOM_MULT, MAX_THINK_MS, SEAT_TURN_ORDER, canBeatWinner, createSeededRng, evaluateTerminalPayoff, findCurrentRoundWinner, getAlgoFlags, getBucket, getPartnerPos, groupIdenticalCards, hashPublicState, isPartnerPos, removeCardsFromHand, resolveAlgoVersion } = require('../ai/card-utils.js');
const { fastFollowPlay, fastLeadPlay, sampleWorldHands } = require('../ai/follow-strategy.js');

function enumerateVoidConstrainedWorlds(unknownCards, player, memory, trumpSuit, currentLevel, maxWorlds = 90) {
  const otherSeats = SEAT_TURN_ORDER.filter(p => p !== player.position);
  const targets = otherSeats.map(pos => memory.seatHandCounts[pos] || 0);
  const totalNeed = targets.reduce((a, b) => a + b, 0);
  if (memory.hiddenBottomCount > 0 || totalNeed !== unknownCards.length) return null;

  // 若无断门约束，快速估算组合数，避免大空间盲目递归
  let est = 1;
  let rem = unknownCards.length;
  for (let i = 0; i < targets.length; i++) {
    const k = targets[i];
    let comb = 1;
    for (let j = 1; j <= k; j++) {
      comb = (comb * (rem - j + 1)) / j;
    }
    est *= comb;
    if (est > maxWorlds + 0.5) return null;
    rem -= k;
  }

  const results = [];
  const assign = otherSeats.map(() => []);
  const buckets = unknownCards.map(c => getBucket(c, trumpSuit, currentLevel));

  const dfs = (idx) => {
    if (results.length > maxWorlds) return;
    if (idx === unknownCards.length) {
      const hands = { top: [], left: [], bottom: [], right: [] };
      hands[player.position] = [...(player.hand || [])];
      for (let s = 0; s < otherSeats.length; s++) {
        hands[otherSeats[s]] = [...assign[s]];
      }
      results.push({ hands, simBottom: [] });
      return;
    }
    const card = unknownCards[idx];
    const b = buckets[idx];
    for (let s = 0; s < otherSeats.length; s++) {
      if (assign[s].length >= targets[s]) continue;
      const pos = otherSeats[s];
      if (memory.knownVoids[pos] && memory.knownVoids[pos].has(b)) continue;
      assign[s].push(card);
      dfs(idx + 1);
      assign[s].pop();
      if (results.length > maxWorlds) return;
    }
  };

  dfs(0);
  if (results.length === 0 || results.length > maxWorlds) return null;
  return results;
}

/**
 * v5-e5 Alpha-Beta 残局求解辅助：生成合法走法 / 排序（分牌、大主牌、跟牌赢墩优先）
 */

function cardCombinations(pool, k) {
  const out = [];
  if (k <= 0) return [[]];
  if (k > pool.length) return out;
  const cur = [];
  const pick = (start) => {
    if (cur.length === k) {
      out.push([...cur]);
      return;
    }
    for (let i = start; i <= pool.length - (k - cur.length); i++) {
      cur.push(pool[i]);
      pick(i + 1);
      cur.pop();
    }
  };
  pick(0);
  return out;
}


function generateMinimaxMoves(hand, roundPlays, trumpSuit, currentLevel) {
  if (!Array.isArray(hand) || hand.length === 0) return [];
  if (!roundPlays || roundPlays.length === 0) {
    const groups = groupIdenticalCards(hand);
    const moves = [];
    for (const grp of groups) {
      moves.push([grp[0]]);
      if (grp.length >= 2) moves.push(grp.slice(0, 2));
      if (grp.length >= 3) moves.push(grp.slice(0, 3));
    }
    return moves;
  }
  const leadCards = roundPlays[0].cards;
  const needCount = Math.min(leadCards.length, hand.length);
  if (needCount >= hand.length) return [[...hand]];
  const leadCard = leadCards[0];
  const leadIsMain = isMainCard(leadCard, trumpSuit, currentLevel);
  const matchCards = hand.filter(c => leadIsMain
    ? isMainCard(c, trumpSuit, currentLevel)
    : (!isMainCard(c, trumpSuit, currentLevel) && c.suit === leadCard.suit));
  if (matchCards.length >= needCount) {
    return cardCombinations(matchCards, needCount);
  }
  const matchSet = new Set(matchCards);
  const others = hand.filter(c => !matchSet.has(c));
  const fills = cardCombinations(others, needCount - matchCards.length);
  const moves = [];
  for (const fill of fills) moves.push([...matchCards, ...fill]);
  return moves;
}


function orderMinimaxMoves(moves, roundPlays, trumpSuit, currentLevel) {
  if (!Array.isArray(moves) || moves.length <= 1) return moves || [];
  const hasLead = Array.isArray(roundPlays) && roundPlays.length > 0;
  const leadCard = hasLead ? roundPlays[0].cards[0] : null;
  const winnerInfo = hasLead ? findCurrentRoundWinner(roundPlays, trumpSuit, currentLevel) : null;
  const ranked = moves.map((cards) => {
    let score = 0;
    for (const c of cards) {
      score += getCardScore(c.value) * 3; // 分牌优先展开
      if (isMainCard(c, trumpSuit, currentLevel)) score += 6; // 大主牌优先展开
      if (getCardPower(c, trumpSuit, currentLevel) >= 8000) score += 4;
    }
    if (winnerInfo && leadCard && canBeatWinner(cards, leadCard, winnerInfo, trumpSuit, currentLevel)) {
      score += 80; // 跟牌赢墩优先展开
    }
    return { cards, score };
  });
  ranked.sort((a, b) => b.score - a.score);
  return ranked.map(x => x.cards);
}

/**
 * v5-e5：Alpha-Beta 剪枝的残局双明手极小极大搜索（我方两席取极大，对手两席取极小）
 * 硬超时回退（Date.now()-startMs >= min(8, maxThinkMs*0.45)）或节点预算耗尽时丢弃未完成世界；
 * 若没有任何完整世界则返回 null，由调用方回退到常规 PIMC 路径。
 */

function solveEndgameAlphaBeta(params) {
  const { candidates, player, gs, situation, remainingActors, worlds, exact, startMs, hardTimeoutMs, nodeBudget } = params;
  const { trumpSuit, currentLevel } = gs;
  const playerPos = player.position;
  const partnerPos = getPartnerPos(playerPos);
  const bankerPos = gs.bankerPosition || null;
  const amBankerTeam = !!situation.amBankerTeam;
  const isMyTeam = (pos) => pos === playerPos || pos === partnerPos;
  const deadline = startMs + hardTimeoutMs;
  const scores = new Map();
  for (const item of candidates) {
    scores.set(item, { totalValue: 0, trick1Wins: 0, scoreSum: 0, count: 0 });
  }
  let worldsUsed = 0;

  function nextSeat(pos) {
    const idx = SEAT_TURN_ORDER.indexOf(pos);
    return SEAT_TURN_ORDER[(idx + 1) % 4];
  }

  function resolveTrick(ctx, hands, trick, idleScore, myGain, isRootTrick, alpha, beta) {
    if (ctx.aborted) return null;
    ctx.nodes++;
    if (ctx.nodes > ctx.nodeBudget || ((ctx.nodes & 63) === 0 && Date.now() >= ctx.deadline)) {
      ctx.aborted = true;
      return null;
    }
    const winnerInfo = findCurrentRoundWinner(trick, trumpSuit, currentLevel);
    const winPos = winnerInfo.play.position;
    let trickScore = 0;
    for (const rp of trick) {
      for (const c of rp.cards) trickScore += getCardScore(c.value);
    }
    const myWon = isMyTeam(winPos);
    const newGain = myGain + (myWon ? trickScore : -trickScore);
    const winIsBanker = bankerPos ? (winPos === bankerPos || isPartnerPos(bankerPos, winPos)) : !myWon;
    const newIdle = idleScore + (winIsBanker ? 0 : trickScore);
    const fw = isRootTrick ? myWon : null;
    if ((hands[playerPos] || []).length === 0) {
      const lastIsBanker = bankerPos ? (winPos === bankerPos || isPartnerPos(bankerPos, winPos)) : false;
      const kouDi = !lastIsBanker;
      const bottomSwing = ctx.bottomScore * (ctx.lastTrickMult || 1);
      const finalIdle = kouDi ? newIdle + bottomSwing : newIdle;
      // 最后一手（remainingCards===0）显式计入底牌分×抠底倍率，按阵营视角统一符号
      const idleBottomLinear = (kouDi ? bottomSwing : -bottomSwing) * 0.25;
      const bottomLinear = amBankerTeam ? -idleBottomLinear : idleBottomLinear;
      const value = evaluateTerminalPayoff(finalIdle, kouDi, ctx.bottomBigJokers, amBankerTeam) + newGain * 0.15 + bottomLinear;
      return { v: value, fw };
    }
    const child = alphaBeta(ctx, hands, [], winPos, newIdle, newGain, false, alpha, beta);
    if (!child) return null;
    return fw === null ? child : { v: child.v, fw };
  }

  function alphaBeta(ctx, hands, trick, turnPos, idleScore, myGain, isRootTrick, alpha, beta) {
    if (ctx.aborted) return null;
    ctx.nodes++;
    if (ctx.nodes > ctx.nodeBudget || ((ctx.nodes & 63) === 0 && Date.now() >= ctx.deadline)) {
      ctx.aborted = true;
      return null;
    }
    const handArr = hands[turnPos] || [];
    if (handArr.length === 0) return null;
    const rawMoves = generateMinimaxMoves(handArr, trick, trumpSuit, currentLevel);
    const moves = orderMinimaxMoves(rawMoves, trick, trumpSuit, currentLevel);
    if (moves.length === 0) return null;
    const isMax = isMyTeam(turnPos);
    let best = isMax ? -Infinity : Infinity;
    let bestFw = null;
    for (const cards of moves) {
      for (const c of cards) {
        const i = handArr.indexOf(c);
        if (i >= 0) handArr.splice(i, 1);
      }
      trick.push({ position: turnPos, cards });
      let child;
      if (trick.length === 4) {
        child = resolveTrick(ctx, hands, trick, idleScore, myGain, isRootTrick, alpha, beta);
      } else {
        child = alphaBeta(ctx, hands, trick, nextSeat(turnPos), idleScore, myGain, isRootTrick, alpha, beta);
      }
      trick.pop();
      for (const c of cards) handArr.push(c);
      if (!child) return null;
      if (isMax) {
        if (child.v > best) { best = child.v; bestFw = child.fw; }
        if (best > alpha) alpha = best;
        if (alpha >= beta) break;
      } else {
        if (child.v < best) { best = child.v; bestFw = child.fw; }
        if (best < beta) beta = best;
        if (alpha >= beta) break;
      }
    }
    return { v: best, fw: bestFw };
  }

  const ctx = { bottomScore: 0, bottomBigJokers: 0, lastTrickMult: LAST_TRICK_BOTTOM_MULT, deadline, nodeBudget, nodes: 0, aborted: false };
  for (let w = 0; w < worlds.length; w++) {
    if (ctx.nodes >= nodeBudget) break;
    if (Date.now() >= deadline) {
      ctx.aborted = true;
      break;
    }
    const world = worlds[w];
    const visibleBottom = Array.isArray(gs.visibleBottomCards) ? gs.visibleBottomCards : world.simBottom;
    ctx.bottomScore = visibleBottom.reduce((s, c) => s + getCardScore(c.value), 0);
    ctx.bottomBigJokers = visibleBottom.filter(c => c.jokerType === 'big').length;
    const worldResults = new Map();
    let worldOk = true;
    for (const item of candidates) {
      if (ctx.aborted || ctx.nodes >= nodeBudget || Date.now() >= deadline) {
        ctx.aborted = true;
        worldOk = false;
        break;
      }
      const hands = {
        top: [...(world.hands.top || [])],
        left: [...(world.hands.left || [])],
        bottom: [...(world.hands.bottom || [])],
        right: [...(world.hands.right || [])]
      };
      const chosenCards = item.cand.cards;
      hands[playerPos] = removeCardsFromHand(hands[playerPos], chosenCards);
      const trick = (gs.roundPlays || []).map(rp => ({ position: rp.position, cards: rp.cards }));
      trick.push({ position: playerPos, cards: chosenCards });
      let res;
      if (trick.length === 4) {
        res = resolveTrick(ctx, hands, trick, situation.idleScore, 0, true, -Infinity, Infinity);
      } else {
        res = alphaBeta(ctx, hands, trick, remainingActors[0], situation.idleScore, 0, true, -Infinity, Infinity);
      }
      if (!res || ctx.aborted) {
        worldOk = false;
        break;
      }
      worldResults.set(item, res);
    }
    if (!worldOk) break;
    worldsUsed++;
    for (const item of candidates) {
      const res = worldResults.get(item);
      const st = scores.get(item);
      st.totalValue += res.v;
      if (res.fw) st.trick1Wins++;
      st.count++;
    }
  }

  if (worldsUsed === 0) return null;
  let best = candidates[0];
  let bestAvg = -Infinity;
  for (const item of candidates) {
    const st = scores.get(item);
    const avg = st && st.count > 0 ? st.totalValue / st.count : -Infinity;
    if (avg > bestAvg + 1e-6 || (Math.abs(avg - bestAvg) <= 1e-6 && item.utility > best.utility)) {
      bestAvg = avg;
      best = item;
    }
  }
  return {
    best,
    bestAvg,
    worldsUsed,
    exact,
    elapsedMs: Date.now() - startMs,
    scores
  };
}

/**
 * P1：残局确定性求解器（默认 hand <= 3 / useC 时 hand <= 4；v5-e5 经 endgameMaxHand/endgameUnknownCap 扩至 hand <= 5 / unknown <= 15）
 * 常规路径：空间 <= 90 且底牌公开时完全穷举；否则在 5ms 硬预算内进行高密度约束世界求解。
 * v5-e5 路径：对每个世界用 Alpha-Beta 剪枝极小极大精确求解，硬超时 min(8, maxThinkMs*0.45)。
 */

function solveEndgame(candidates, player, gs, memory, situation, remainingActors, options = {}) {
  const hand = (player && Array.isArray(player.hand)) ? player.hand : [];
  if (hand.length === 0) return null;
  if (!candidates || candidates.length === 0) return null;

  const flags = getAlgoFlags(resolveAlgoVersion(options));
  const { useV1, useP0, useC } = flags;
  const useAlphaBeta = Number(flags.endgameMaxHand) > 0 || Number(flags.endgameUnknownCap) > 0;
  const maxHand = Number(flags.endgameMaxHand) > 0 ? Number(flags.endgameMaxHand) : (useC ? 4 : 3);
  if (hand.length > maxHand) return null;
  const unknownCap = Number(flags.endgameUnknownCap) > 0
    ? Number(flags.endgameUnknownCap)
    : ((useC && hand.length === 4) ? 12 : hand.length * 3 + 6);
  if (memory.unknownCards.length > unknownCap) return null;
  const { trumpSuit, currentLevel } = gs;
  const thinkMs = Number.isFinite(Number(options.maxThinkMs)) ? Number(options.maxThinkMs) : MAX_THINK_MS;
  const maxBudgetMs = useAlphaBeta
    ? Math.max(0.5, Math.min(8, thinkMs * 0.45))
    : (Number.isFinite(Number(options.maxThinkMs)) ? Math.min(5, Math.max(1, Number(options.maxThinkMs))) : 5);
  const startMs = Date.now();

  let worlds = enumerateVoidConstrainedWorlds(memory.unknownCards, player, memory, trumpSuit, currentLevel, 90);
  const exact = Array.isArray(worlds);
  if (!worlds) {
    const rng = createSeededRng(hashPublicState(player, gs, memory));
    const sampleCap = maxBudgetMs >= 4 ? 48 : 24;
    worlds = [];
    for (let w = 0; w < sampleCap; w++) {
      worlds.push(sampleWorldHands(memory.unknownCards, player, remainingActors, memory, trumpSuit, currentLevel, rng));
    }
  }

  if (useAlphaBeta) {
    // 固定节点预算（≤1200）+ 硬超时双保险：节点预算先于墙钟触发，保证锁步复现且单次求解不超预算
    const nodeBudget = Math.max(200, Math.min(1200, Math.floor(maxBudgetMs * 150)));
    return solveEndgameAlphaBeta({
      candidates, player, gs, memory, situation, remainingActors, worlds, exact, startMs,
      hardTimeoutMs: maxBudgetMs,
      nodeBudget
    });
  }

  const scores = new Map();
  for (const item of candidates) {
    scores.set(item, { totalValue: 0, trick1Wins: 0, scoreSum: 0, count: 0 });
  }

  let worldsUsed = 0;
  for (let w = 0; w < worlds.length; w++) {
    if (w > 0 && (Date.now() - startMs) >= maxBudgetMs) break;
    const world = worlds[w];
    worldsUsed++;

    const visibleBottom = Array.isArray(gs.visibleBottomCards) ? gs.visibleBottomCards : world.simBottom;
    const bottomScore = visibleBottom.reduce((s, c) => s + getCardScore(c.value), 0);
    const bottomBigJokers = visibleBottom.filter(c => c.jokerType === 'big').length;

    for (const item of candidates) {
      const simHands = {
        top: [...world.hands.top],
        left: [...world.hands.left],
        bottom: [...world.hands.bottom],
        right: [...world.hands.right]
      };
      let simIdleScore = situation.idleScore;
      let myTeamScoreGain = 0;
      let firstTrickWon = false;
      let lastWinnerPos = player.position;

      const rolloutCtx = {
        knownVoids: memory.knownVoids,
        bankerPosition: gs.bankerPosition || null,
        amBankerTeam: situation.amBankerTeam,
        simIdleScore,
        needForBanker: Math.max(0, 120 - simIdleScore),
        tricksLeft: (simHands[player.position] || []).length,
        bottomBigJokers,
        enhanced: useP0
      };

      const simRound1 = [...(gs.roundPlays || [])];
      const chosenCards = item.cand.cards;
      simHands[player.position] = removeCardsFromHand(simHands[player.position], chosenCards);
      simRound1.push({ position: player.position, cards: chosenCards });
      for (const pos of remainingActors) {
        const play = fastFollowPlay(simHands[pos], simRound1, pos, trumpSuit, currentLevel, useV1, rolloutCtx);
        simHands[pos] = removeCardsFromHand(simHands[pos], play);
        simRound1.push({ position: pos, cards: play });
      }

      const w1 = findCurrentRoundWinner(simRound1, trumpSuit, currentLevel);
      const r1Score = simRound1.reduce((s, rp) => s + rp.cards.reduce((a, c) => a + getCardScore(c.value), 0), 0);
      lastWinnerPos = w1.play.position;
      const w1IsMyTeam = lastWinnerPos === player.position || isPartnerPos(player.position, lastWinnerPos);
      if (w1IsMyTeam) {
        firstTrickWon = true;
        myTeamScoreGain += r1Score;
      } else {
        myTeamScoreGain -= r1Score;
      }
      const w1IsBankerTeam = gs.bankerPosition
        ? (lastWinnerPos === gs.bankerPosition || isPartnerPos(gs.bankerPosition, lastWinnerPos))
        : !w1IsMyTeam;
      if (!w1IsBankerTeam) simIdleScore += r1Score;

      let curLeader = lastWinnerPos;
      while ((simHands[player.position] || []).length > 0) {
        rolloutCtx.simIdleScore = simIdleScore;
        rolloutCtx.needForBanker = Math.max(0, 120 - simIdleScore);
        rolloutCtx.tricksLeft = (simHands[player.position] || []).length;
        const leadPlay = fastLeadPlay(simHands[curLeader], trumpSuit, currentLevel, curLeader, rolloutCtx);
        if (leadPlay.length === 0) break;
        simHands[curLeader] = removeCardsFromHand(simHands[curLeader], leadPlay);
        const trick = [{ position: curLeader, cards: leadPlay }];
        const leadIdx = SEAT_TURN_ORDER.indexOf(curLeader);
        for (let off = 1; off <= 3; off++) {
          const pos = SEAT_TURN_ORDER[(leadIdx + off) % 4];
          const fPlay = fastFollowPlay(simHands[pos], trick, pos, trumpSuit, currentLevel, useV1, rolloutCtx);
          simHands[pos] = removeCardsFromHand(simHands[pos], fPlay);
          trick.push({ position: pos, cards: fPlay });
        }
        const wt = findCurrentRoundWinner(trick, trumpSuit, currentLevel);
        const tScore = trick.reduce((s, rp) => s + rp.cards.reduce((a, c) => a + getCardScore(c.value), 0), 0);
        lastWinnerPos = wt.play.position;
        const wtIsMyTeam = lastWinnerPos === player.position || isPartnerPos(player.position, lastWinnerPos);
        if (wtIsMyTeam) myTeamScoreGain += tScore;
        else myTeamScoreGain -= tScore;
        const wtIsBankerTeam = gs.bankerPosition
          ? (lastWinnerPos === gs.bankerPosition || isPartnerPos(gs.bankerPosition, lastWinnerPos))
          : !wtIsMyTeam;
        if (!wtIsBankerTeam) simIdleScore += tScore;
        curLeader = lastWinnerPos;
      }

      const lastIsBanker = gs.bankerPosition
        ? (lastWinnerPos === gs.bankerPosition || isPartnerPos(gs.bankerPosition, lastWinnerPos))
        : false;
      const kouDi = !lastIsBanker;
      const finalIdle = kouDi ? simIdleScore + bottomScore : simIdleScore;
      const payoff = evaluateTerminalPayoff(finalIdle, kouDi, bottomBigJokers, situation.amBankerTeam) + myTeamScoreGain * 0.15;

      const stat = scores.get(item);
      stat.totalValue += payoff;
      if (firstTrickWon) stat.trick1Wins++;
      stat.scoreSum += myTeamScoreGain;
      stat.count++;
    }
  }

  let best = candidates[0];
  let bestAvg = -Infinity;
  for (const item of candidates) {
    const st = scores.get(item);
    const avg = st && st.count > 0 ? st.totalValue / st.count : -Infinity;
    if (avg > bestAvg + 1e-6 || (Math.abs(avg - bestAvg) <= 1e-6 && item.utility > best.utility)) {
      bestAvg = avg;
      best = item;
    }
  }

  return {
    best,
    bestAvg,
    worldsUsed,
    exact,
    elapsedMs: Date.now() - startMs,
    scores
  };
}

/**
 * 第四层：生成合法且具战术代表性的候选出牌列表
 */

module.exports = {
  cardCombinations,
  enumerateVoidConstrainedWorlds,
  generateMinimaxMoves,
  orderMinimaxMoves,
  solveEndgame,
  solveEndgameAlphaBeta
};
