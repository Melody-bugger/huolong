// 攉龙 AI 跟牌/记牌局势与旧版 rollout 策略（Stage 93 从 hint-ai.js 原样搬移，不改逻辑）
'use strict';
const {
  OPPOSITE_POSITION,
  VALUE_RANK,
  createDeck,
  isMainCard,
  getCardScore,
  getCardPower,
  validateLead
} = require('../rules');
const { extractStateFeatures, predictValue, loadValueModel } = require('../value-net');
const { DEFAULT_V5_WEIGHTS, LOOKAHEAD_TRICKS, MAX_THINK_MS, SEAT_TURN_ORDER, WORLD_COUNT, buildRemainingCardTracker, canBeatWinner, clamp, createSeededRng, evaluateTerminalPayoff, extractHistoryTricks, findCurrentRoundWinner, getAlgoFlags, getBucket, getPartnerPos, getRemainingActors, getStage90Seats, groupIdenticalCards, hashPublicState, inferVoidSuits, isCardHighProtect, isPartnerPos, listSameTypeCandidates, pickWeightedIndex, removeCardsFromHand, resolveAlgoVersion, resolveStage90Flags } = require('./card-utils.js');

// Same max and empty-array result as rules; avoid map/spread in rollout comparisons.
function getPlayPower(cards, trumpSuit, currentLevel) {
  let power = -Infinity;
  for (const card of cards) power = Math.max(power, getCardPower(card, trumpSuit, currentLevel));
  return power;
}

// Stable first element of a sorted copy; never reorder physical card instances.
function stableFirst(cards, compare) {
  let best = cards[0];
  for (let i = 1; i < cards.length; i++) if (compare(cards[i], best) < 0) best = cards[i];
  return best;
}

function buildPublicMemory(player, gs) {
  const { trumpSuit, currentLevel } = gs;
  const hand = Array.isArray(player.hand) ? player.hand : [];
  const roundPlays = Array.isArray(gs.roundPlays) ? gs.roundPlays : [];
  const playedHistory = Array.isArray(gs.playedHistory) ? gs.playedHistory : [];
  const visibleBottom = Array.isArray(gs.visibleBottomCards) ? gs.visibleBottomCards : null;
  const historyTricks = extractHistoryTricks(playedHistory);

  const seenIds = new Set();
  const myHandScore = hand.reduce((sum, c) => {
    if (c && c.id) seenIds.add(c.id);
    return sum + getCardScore(c && c.value);
  }, 0);

  let playedScore = 0;
  for (const trick of historyTricks) {
    for (const p of trick) {
      for (const c of (p && Array.isArray(p.cards) ? p.cards : [])) {
        if (c && c.id) {
          if (!seenIds.has(c.id)) {
            seenIds.add(c.id);
            playedScore += getCardScore(c.value);
          }
        } else if (c) {
          playedScore += getCardScore(c.value);
        }
      }
    }
  }

  let tableScore = 0;
  for (const rp of roundPlays) {
    for (const c of (rp && Array.isArray(rp.cards) ? rp.cards : [])) {
      tableScore += getCardScore(c && c.value);
      if (c && c.id) seenIds.add(c.id);
    }
  }

  let visibleBottomScore = 0;
  let bottomBigJokers = Number.isFinite(Number(gs.bottomBigJokers)) ? Number(gs.bottomBigJokers) : 0;
  if (visibleBottom) {
    bottomBigJokers = 0;
    for (const c of visibleBottom) {
      if (c && c.id) seenIds.add(c.id);
      visibleBottomScore += getCardScore(c && c.value);
      if (c && c.jokerType === 'big') bottomBigJokers++;
    }
  }

  const fullDeck = createDeck();
  const unknownCards = [];
  const unknownByBucket = { __main__: [], spade: [], heart: [], diamond: [], club: [] };
  const unknownScoreByBucket = { __main__: 0, spade: 0, heart: 0, diamond: 0, club: 0 };
  const unknownScoreCountByBucket = { __main__: 0, spade: 0, heart: 0, diamond: 0, club: 0 };
  let remainingOutsideScore = 0;

  for (const card of fullDeck) {
    if (seenIds.has(card.id)) continue;
    unknownCards.push(card);
    const sc = getCardScore(card.value);
    remainingOutsideScore += sc;
    const b = getBucket(card, trumpSuit, currentLevel);
    if (!unknownByBucket[b]) unknownByBucket[b] = [];
    unknownByBucket[b].push(card);
    unknownScoreByBucket[b] = (unknownScoreByBucket[b] || 0) + sc;
    if (sc > 0) unknownScoreCountByBucket[b] = (unknownScoreCountByBucket[b] || 0) + 1;
  }

  // 断门推断 + 对家上一次同门出分信号推断
  const knownVoids = { top: new Set(), left: new Set(), bottom: new Set(), right: new Set() };
  const partnerNoScoreBuckets = new Set();
  const partnerPos = OPPOSITE_POSITION[player.position];

  const analyzeTrickSignals = (trickPlays) => {
    if (!Array.isArray(trickPlays) || trickPlays.length === 0) return;
    const lead = trickPlays[0];
    if (!lead || !Array.isArray(lead.cards) || lead.cards.length === 0) return;
    const leadBucket = (lead.leadIsMain !== undefined || lead.leadSuit)
      ? (lead.leadIsMain ? '__main__' : lead.leadSuit)
      : getBucket(lead.cards[0], trumpSuit, currentLevel);

    for (let i = 1; i < trickPlays.length; i++) {
      const p = trickPlays[i];
      if (!p || !p.position || !Array.isArray(p.cards) || !knownVoids[p.position]) continue;
      if (p.cards.some(c => getBucket(c, trumpSuit, currentLevel) !== leadBucket)) {
        knownVoids[p.position].add(leadBucket);
      }
    }

    // 检查对家在“我方已出牌并领先”或“我方首出”的轮次中是否出了分牌
    if (partnerPos && trickPlays.length >= 2) {
      const partnerIdxInTrick = trickPlays.findIndex(p => p && p.position === partnerPos);
      if (partnerIdxInTrick > 0) {
        const prefixWinner = findCurrentRoundWinner(trickPlays.slice(0, partnerIdxInTrick), trumpSuit, currentLevel);
        const myIdxInTrick = trickPlays.findIndex(p => p && p.position === player.position);
        const partnerPlay = trickPlays[partnerIdxInTrick];
        const partnerScore = (partnerPlay.cards || []).reduce((s, c) => s + getCardScore(c && c.value), 0);
        const myTeamLeadingBeforePartner = prefixWinner && prefixWinner.play &&
          (prefixWinner.play.position === player.position || (myIdxInTrick >= 0 && myIdxInTrick < partnerIdxInTrick && isPartnerPos(player.position, prefixWinner.play.position)));
        if (myTeamLeadingBeforePartner) {
          if (partnerScore === 0) partnerNoScoreBuckets.add(leadBucket);
          else partnerNoScoreBuckets.delete(leadBucket);
        }
      }
    }
  };

  // 兼容旧扁平 playedHistory 与 Stage90 墩级 playedHistory（含 plays）
  for (const trick of historyTricks) {
    for (const item of trick) {
      if (!item || !item.position || !Array.isArray(item.cards) || item.cards.length === 0) continue;
      if (item.leadSuit || item.leadIsMain !== undefined) {
        const itemBucket = item.leadIsMain ? '__main__' : item.leadSuit;
        if (itemBucket && item.cards.some(c => getBucket(c, trumpSuit, currentLevel) !== itemBucket)) {
          if (knownVoids[item.position]) knownVoids[item.position].add(itemBucket);
        }
      }
    }
    analyzeTrickSignals(trick);
  }
  analyzeTrickSignals(roundPlays);

  const inferredVoids = inferVoidSuits(playedHistory, { trumpSuit, currentLevel });
  for (const pos of SEAT_TURN_ORDER) {
    if (!knownVoids[pos] || !inferredVoids[pos]) continue;
    for (const suit of inferredVoids[pos]) knownVoids[pos].add(suit);
  }

  // 公开各座位剩余张数（兼容 handCounts 对象/数组、seatHandCounts 对象）
  const seatHandCounts = {};
  const actedThisRound = new Set(roundPlays.map(rp => rp && rp.position).filter(Boolean));
  for (const pos of SEAT_TURN_ORDER) {
    const posIdx = SEAT_TURN_ORDER.indexOf(pos);
    let resolved = null;
    if (gs.seatHandCounts && Number.isFinite(Number(gs.seatHandCounts[pos]))) {
      resolved = Number(gs.seatHandCounts[pos]);
    } else if (gs.handCounts) {
      if (Array.isArray(gs.handCounts) && Number.isFinite(Number(gs.handCounts[posIdx]))) {
        resolved = Number(gs.handCounts[posIdx]);
      } else if (!Array.isArray(gs.handCounts) && Number.isFinite(Number(gs.handCounts[pos]))) {
        resolved = Number(gs.handCounts[pos]);
      }
    }
    if (resolved !== null) {
      seatHandCounts[pos] = Math.max(0, resolved);
    } else if (pos === player.position) {
      seatHandCounts[pos] = hand.length;
    } else {
      // 审计修复④：兜底估算按本墩首出张数扣减——对子/三张按扣 1 张会产生 1-2 张误差，
      // 导致假想调用方 PIMC 的 remainingPool 守恒校验失败被静默关闭
      const leadPlayLen = roundPlays.length > 0 && roundPlays[0] && Array.isArray(roundPlays[0].cards)
        ? Math.max(1, roundPlays[0].cards.length)
        : 1;
      seatHandCounts[pos] = Math.max(0, hand.length - (actedThisRound.has(pos) ? leadPlayLen : 0));
    }
  }

  const stage90Seats = getStage90Seats(player, gs);
  const isActualBanker = !!(player && player.position && gs.bankerPosition && player.position === gs.bankerPosition) ||
    (stage90Seats.mySeat >= 0 && stage90Seats.mySeat === stage90Seats.bankerSeat);
  const remainingTracker = hand.length <= 6
    ? buildRemainingCardTracker(playedHistory, hand, { trumpSuit, currentLevel }, {
        isBanker: isActualBanker,
        bottomCards: isActualBanker ? visibleBottom : null
      })
    : null;

  return {
    unknownCards,
    unknownByBucket,
    unknownScoreByBucket,
    unknownScoreCountByBucket,
    knownVoids,
    partnerNoScoreBuckets,
    seatHandCounts,
    hiddenBottomCount: visibleBottom ? 0 : 6,
    playedScore,
    myHandScore,
    visibleBottomScore,
    tableScore,
    remainingOutsideScore,
    remainingTotalScore: myHandScore + remainingOutsideScore,
    bottomBigJokers,
    remainingTracker
  };
}

/**
 * 第二层：120 分坐庄、保底、抠底与打通局势评估
 */

function analyzeScoreSituation(player, gs, memory) {
  const idleScore = Number(gs.idleScore) || 0;
  const bankerPos = gs.bankerPosition || null;
  const amBankerTeam = !!(bankerPos && (player.position === bankerPos || isPartnerPos(player.position, bankerPos)));
  const tricksLeft = Array.isArray(player.hand) ? player.hand.length : 0;
  const maxPossibleIdleScore = idleScore + memory.tableScore + memory.remainingTotalScore;
  const needForBanker = Math.max(0, 120 - idleScore);
  const canReachBanker = idleScore >= 120 || maxPossibleIdleScore >= 120;
  const hasEnoughScore = amBankerTeam ? (maxPossibleIdleScore < 120) : (idleScore >= 120);

  let mode;
  let situationText;
  if (amBankerTeam) {
    if (idleScore === 0 && tricksLeft <= 12) {
      mode = 'banker_blowout_hunt';
      situationText = '庄家冲零封打通，严防放分';
    } else if (maxPossibleIdleScore < 120) {
      mode = 'banker_locked';
      situationText = '已锁定保庄，重心留主保底升级';
    } else if (idleScore < 120) {
      mode = 'banker_defend_120';
      situationText = `死守 120 分红线（闲家差 ${needForBanker} 分）`;
    } else {
      mode = 'banker_protect_bottom';
      situationText = '闲家已过 120 分，重心留大主守底防抠底';
    }
  } else {
    if (idleScore >= 120) {
      mode = 'idle_locked_seek_koudi';
      situationText = memory.bottomBigJokers > 0
        ? `已够 120 分坐庄！底有 ${memory.bottomBigJokers} 大王，留大主冲抠底`
        : '已够 120 分坐庄，留大主冲末墩抠底升级';
    } else if (canReachBanker) {
      mode = 'idle_chase_120';
      situationText = `距 120 分坐庄差 ${needForBanker} 分（场外余 ${memory.remainingOutsideScore + memory.tableScore} 分）`;
    } else {
      mode = 'idle_desperate_koudi';
      situationText = '分已不够坐庄，全力留主抢末墩抠底阻庄升级';
    }
  }

  return {
    amBankerTeam,
    idleScore,
    needForBanker,
    maxPossibleIdleScore,
    canReachBanker,
    hasEnoughScore,
    tricksLeft,
    mode,
    situationText
  };
}

/**
 * V5-B 核心：保底与保分动态权衡量化建模（零透视，仅用己方手牌 + memory 公开信息）
 * @returns {{idleReach120Prob, keepBottomProb, bottomValueFactor, dynamicScoreStakes, bottomProtectWeight, scoreLineDecided, bottomHopeless, bottomContestible}}
 */

function computeBottomVsScoreTradeoff(player, gs, memory, situation, W) {
  const idleScore = situation.idleScore;
  const amBankerTeam = situation.amBankerTeam;
  const canReachBanker = situation.canReachBanker;
  const needForBanker = situation.needForBanker;
  const tricksLeft = situation.tricksLeft;

  // 1. 闲家达标 120 分概率 idleReach120Prob
  let idleReach120Prob;
  if (idleScore >= 120) {
    idleReach120Prob = 1.0;
  } else if (!canReachBanker) {
    idleReach120Prob = 0.0;
  } else {
    const availScore = Math.max(1, memory.remainingOutsideScore + memory.tableScore);
    const needRatio = needForBanker / availScore;
    idleReach120Prob = clamp(0, 1, 1 - (needRatio - 0.14) / 0.52);
    // 残局轮次温和修正
    if (tricksLeft <= 6 && needForBanker > tricksLeft * 10) {
      idleReach120Prob *= clamp(0.3, 1.0, tricksLeft / 6);
    }
  }

  // 2. 我方保底/抠底概率 keepBottomProb（零透视）
  const hand = player.hand || [];
  const trumpSuit = gs.trumpSuit;
  const currentLevel = gs.currentLevel;
  const myMainCards = hand.filter(c => isMainCard(c, trumpSuit, currentLevel));
  const myMainCount = myMainCards.length;
  const unknownMain = memory.unknownByBucket.__main__ || [];
  const unknownMainCount = unknownMain.length;

  // 计算绝顶主牌数（在 unknownMain 中无更大牌的己方主牌）
  let myBossTrumps = 0;
  for (const c of myMainCards) {
    const myPow = getCardPower(c, trumpSuit, currentLevel);
    let isBoss = true;
    for (const u of unknownMain) {
      if (getCardPower(u, trumpSuit, currentLevel) > myPow) {
        isBoss = false;
        break;
      }
    }
    if (isBoss) myBossTrumps++;
  }

  const myTopTrumps = myMainCards.filter(c => getCardPower(c, trumpSuit, currentLevel) >= 7000).length;
  // 主牌对子/三张组数
  const mainGroups = groupIdenticalCards(myMainCards);
  const myTrumpPairs = mainGroups.filter(g => g.length >= 2).length;

  // 已知断主的对手人数
  const knownVoids = memory.knownVoids || {};
  let oppsWithTrump = 0;
  for (const pos of SEAT_TURN_ORDER) {
    if (pos === player.position || pos === getPartnerPos(player.position)) continue;
    if (!knownVoids[pos] || !knownVoids[pos].has('__main__')) oppsWithTrump++;
  }
  const oppsVoidMain = 2 - oppsWithTrump;

  const myMainRatio = myMainCount / Math.max(1, myMainCount + unknownMainCount / 3);

  let keepBottomProb;
  if (myMainCount === 0) {
    keepBottomProb = 0.08 + oppsVoidMain * 0.06;
  } else {
    keepBottomProb = clamp(0.05, 0.95,
      0.32
      + Math.min(3, myBossTrumps) * 0.20
      + Math.min(3, Math.max(0, myTopTrumps - myBossTrumps)) * 0.07
      + Math.min(2, myTrumpPairs) * 0.08
      + oppsVoidMain * 0.13
      + clamp(-0.16, 0.16, (myMainRatio - 1) * 0.22)
    );
  }

  // 修正 keepBottomProb 末期失真：场外已无主牌且己方有主时，保底概率极高
  if (unknownMainCount === 0 && myMainCount >= 1) {
    keepBottomProb = Math.max(keepBottomProb, 0.90);
  }

  // 3. 底牌价值因子 bottomValueFactor
  const knownBJ = memory.bottomBigJokers || 0;
  let bottomDelta, bottomValueFactor;
  if (knownBJ >= 3) {
    bottomDelta = 96;
    bottomValueFactor = W.bottomValueFactor3 || 2.60;
  } else if (knownBJ === 2) {
    bottomDelta = 70;
    bottomValueFactor = W.bottomValueFactor2 || 2.20;
  } else if (knownBJ === 1) {
    bottomDelta = 34;
    bottomValueFactor = W.bottomValueFactor1 || 1.65;
  } else {
    bottomDelta = 10;
    bottomValueFactor = W.bottomValueFactor0 || 1.0;
  }

  // 4. 四象限「胜/平/止损」权衡（替代原三情形）
  
  // 新增关键状态信号
  const blowoutPossible = amBankerTeam
    ? (idleScore === 0 && tricksLeft <= 12)  // 庄家视角：闲家零分且剩余墩数不多
    : ((idleScore + memory.remainingOutsideScore + memory.tableScore) >= 300);  // 闲家视角：理论总分可达300
  
  const scoreDefenseDoomed = idleReach120Prob >= (W.idleReach120ProbDoomed || 0.84);
  const scoreLocked = amBankerTeam
    ? (idleReach120Prob <= (W.idleReach120ProbLocked || 0.12))
    : (idleScore >= 120);
  const scoreChaseHopeless = idleReach120Prob <= (W.idleReach120ProbHopeless || 0.16);
  const scoreLineDecided = amBankerTeam
    ? (scoreDefenseDoomed || scoreLocked)
    : (scoreChaseHopeless || scoreLocked);

  const bottomHopelessThreshold = W.bottomHopelessThreshold || 0.22;
  const bottomHopeless = keepBottomProb <= bottomHopelessThreshold;

  let dynamicScoreStakes, bottomProtectWeight;
  let quadrantLabel = 'q1'; // 只读诊断字段，不参与任何决策计算

  // 特殊例外：庄家120已失守+底牌也基本保不住，不再死护底牌
  const specialGiveUp = amBankerTeam && idleScore >= 120 && bottomHopeless;

  if (blowoutPossible) {
    // 象限 4：零封/300 打通冲刺局
    quadrantLabel = 'blowout';
    dynamicScoreStakes = 1.55;
    bottomProtectWeight = clamp(1.35, 2.20, bottomValueFactor * (1 + keepBottomProb * 0.5));
  } else if (specialGiveUp) {
    // 特殊例外：庄家120已失守+保底无望，及时止损
    quadrantLabel = 'specialGiveUp';
    dynamicScoreStakes = 0.45;
    bottomProtectWeight = 0.45;
  } else if (scoreLineDecided && !blowoutPossible) {
    // 象限 2：120 分已定局 · 冲抠底/死守底
    quadrantLabel = 'q2';
    dynamicScoreStakes = clamp(0.40, 0.65, 0.45 + 0.20 * keepBottomProb);
    bottomProtectWeight = clamp(1.00, 2.00, (1.10 + 0.55 * keepBottomProb) * bottomValueFactor);
  } else if (!scoreLineDecided && bottomHopeless) {
    // 象限 3：保底无望但 120 分未定 · 保交叉止损局
    quadrantLabel = 'q3';
    const scoreTension = 1 - Math.abs(idleReach120Prob - 0.5);
    dynamicScoreStakes = clamp(1.40, 1.70, 1.40 + 0.30 * scoreTension);
    bottomProtectWeight = 0.35;  // 释放主牌保 120 分
  } else {
    // 象限 1：双未定 · 焦灼局（按期望收益动态平衡）
    quadrantLabel = 'q1';
    const scoreTension = 4 * idleReach120Prob * (1 - idleReach120Prob);
    const bottomTension = 4 * keepBottomProb * (1 - keepBottomProb);
    const scoreValue = 28;  // 边际分数价值
    const bottomValue = bottomDelta;  // 边际保底价值
    dynamicScoreStakes = clamp(0.65, 1.65, 0.70 + 0.90 * scoreTension * (scoreValue / Math.max(20, bottomValue * 0.45 + 18)));
    bottomProtectWeight = clamp(0.35, 1.85, (0.55 + 0.75 * keepBottomProb + 0.35 * bottomTension) * bottomValueFactor);
  }

  // Clamp bottomProtectWeight to [min, max] before return
  bottomProtectWeight = clamp(W.bottomProtectWeightMin || 0.35, W.bottomProtectWeightMax || 2.20, bottomProtectWeight);

  return {
    idleReach120Prob,
    keepBottomProb,
    bottomValueFactor,
    bottomDelta,
    dynamicScoreStakes,
    bottomProtectWeight,
    scoreLineDecided,
    bottomHopeless,
    scoreDefenseDoomed,
    scoreLocked,
    scoreChaseHopeless,
    blowoutPossible,
    quadrantLabel  // 只读诊断字段，不参与任何决策
  };
}

/**
 * 镜像 settlement.js 的终局积分价值函数（正值代表我方有利）
 */

function sampleWorldHands(unknownCards, player, remainingActors, memory, trumpSuit, currentLevel, rng) {
  const otherSeats = SEAT_TURN_ORDER.filter(p => p !== player.position);
  const partnerPos = getPartnerPos(player.position);
  const targets = {};
  for (const pos of otherSeats) {
    targets[pos] = memory.seatHandCounts[pos] || 0;
  }

  // 扣出隐藏底牌：按庄家真实埋底倾向加权抽取（0 分非主低牌优先，A/分牌/主牌权重低；严禁偷看真实底牌）
  const pool = [...unknownCards];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  let simBottom = [];
  if (memory.hiddenBottomCount > 0 && pool.length >= memory.hiddenBottomCount) {
    const needB = Math.min(memory.hiddenBottomCount, pool.length);
    const bWeights = new Array(pool.length);
    for (let idx = 0; idx < pool.length; idx++) {
      const c = pool[idx];
      if (isMainCard(c, trumpSuit, currentLevel)) bWeights[idx] = 0.2;
      else if (getCardScore(c.value) > 0) bWeights[idx] = 0.35;
      else if (c.value === 'A') bWeights[idx] = 0.25;
      else bWeights[idx] = 1.0;
    }
    for (let k = 0; k < needB; k++) {
      const idx = pickWeightedIndex(bWeights, rng);
      simBottom.push(pool.splice(idx, 1)[0]);
      bWeights.splice(idx, 1);
    }
  }

  // 最受限优先：仅当存在已知断门时按桶断门数分桶重排，O(N) 避免在 sort 内重复计算
  const hasAnyVoid = otherSeats.some(pos => memory.knownVoids[pos] && memory.knownVoids[pos].size > 0);
  if (hasAnyVoid) {
    const voidCountByBucket = { __main__: 0, spade: 0, heart: 0, diamond: 0, club: 0 };
    for (const b of ['__main__', 'spade', 'heart', 'diamond', 'club']) {
      let vc = 0;
      for (const pos of otherSeats) {
        if (memory.knownVoids[pos] && memory.knownVoids[pos].has(b)) vc++;
      }
      voidCountByBucket[b] = vc;
    }
    const ordered = [[], [], [], []];
    for (const card of pool) ordered[voidCountByBucket[getBucket(card, trumpSuit, currentLevel)] || 0].push(card);
    let cursor = 0;
    for (let count = 3; count >= 0; count--) for (const card of ordered[count]) pool[cursor++] = card;
  }

  const hands = { top: [], left: [], bottom: [], right: [] };
  hands[player.position] = [...(player.hand || [])];

  const leftover = [];
  const eligible = [], seatWeights = [], need = [];
  for (const card of pool) {
    const bucket = getBucket(card, trumpSuit, currentLevel);
    eligible.length = 0;
    for (const pos of otherSeats) if (hands[pos].length < targets[pos] &&
      !(memory.knownVoids[pos] && memory.knownVoids[pos].has(bucket))) eligible.push(pos);
    if (eligible.length > 0) {
      const cScore = getCardScore(card.value);
      seatWeights.length = 0;
      for (const pos of eligible) {
        const remCap = Math.max(1, targets[pos] - hands[pos].length);
        let sig = 1.0;
        if (pos === partnerPos && cScore > 0 && memory.partnerNoScoreBuckets && memory.partnerNoScoreBuckets.has(bucket)) {
          sig = 0.35;
        }
        seatWeights.push(remCap * sig);
      }
      const pick = eligible[pickWeightedIndex(seatWeights, rng)];
      hands[pick].push(card);
    } else {
      leftover.push(card);
    }
  }

  for (const card of leftover) {
    need.length = 0;
    for (const pos of otherSeats) if (hands[pos].length < targets[pos]) need.push(pos);
    if (need.length === 0) break;
    const pick = need[Math.floor(rng() * need.length)];
    hands[pick].push(card);
  }

  return { hands, simBottom };
}


function fastFollowPlay(hand, roundPlays, pos, trumpSuit, currentLevel, useCleanBeat = true, rolloutCtx = null) {
  if (!hand || hand.length === 0) return [];
  const queries = rolloutCtx && rolloutCtx.cardQueries;
  const cardPower = queries ? queries.power : c => getCardPower(c, trumpSuit, currentLevel);
  const mainOf = queries ? queries.main : c => isMainCard(c, trumpSuit, currentLevel);
  const scoreOf = queries ? queries.score : c => getCardScore(c.value);
  const bucketOf = queries ? queries.bucket : c => getBucket(c, trumpSuit, currentLevel);
  const leadCards = roundPlays[0].cards;
  const needCount = Math.min(leadCards.length, hand.length);
  const leadCard = leadCards[0];
  const leadIsMain = mainOf(leadCard);
  const leadBucket = leadIsMain ? '__main__' : leadCard.suit;
  const matchCards = hand.filter(c => bucketOf(c) === leadBucket);
  if (leadCards.length === 1 && matchCards.length === 1) return matchCards;
  // Invocation-local cache: no card mutation or shared scratch across reentry.
  const powers = new Map();
  const powerOf = queries ? cardPower : card => {
    let power = powers.get(card);
    if (power === undefined) { power = cardPower(card); powers.set(card, power); }
    return power;
  };
  const playPower = cards => {
    let power = -Infinity;
    for (const card of cards) power = Math.max(power, powerOf(card));
    return power;
  };
  const enhanced = Boolean(rolloutCtx && rolloutCtx.enhanced);
  const trickScore = roundPlays.reduce((s, rp) => s + (rp.cards || []).reduce((a, c) => a + scoreOf(c), 0), 0);
  const needKouDiProtect = Boolean(
    rolloutCtx && hand.length <= 4 &&
    (rolloutCtx.simIdleScore >= 120 || rolloutCtx.bottomBigJokers > 0)
  );
  const oppMayRuffAfter = () => {
    if (!rolloutCtx || !rolloutCtx.knownVoids || leadIsMain) return false;
    const { remainingOpps } = getRemainingActors(pos, roundPlays);
    return remainingOpps.some(opp =>
      rolloutCtx.knownVoids[opp] &&
      rolloutCtx.knownVoids[opp].has(leadBucket) &&
      !rolloutCtx.knownVoids[opp].has('__main__')
    );
  };

  const winnerInfo = findCurrentRoundWinner(roundPlays, trumpSuit, currentLevel);
  const partnerWin = winnerInfo && isPartnerPos(pos, winnerInfo.play.position);

  if (matchCards.length >= needCount) {
    if (partnerWin) {
      const winnerIsBig = winnerInfo.isMain
        ? winnerInfo.power >= 7000
        : winnerInfo.power >= VALUE_RANK.Q;
      let safeToFeed = roundPlays.length === 3 || winnerIsBig;
      if (safeToFeed && oppMayRuffAfter()) safeToFeed = false;
      const compareFeed = (a, b) => (
        safeToFeed
          ? (scoreOf(b) - scoreOf(a) || powerOf(a) - powerOf(b))
          : (scoreOf(a) - scoreOf(b) || powerOf(a) - powerOf(b))
      );
      if (needCount === 1) return [stableFirst(matchCards, compareFeed)];
      const feed = [...matchCards].sort(compareFeed);
      return feed.slice(0, needCount);
    }
    const beating = listSameTypeCandidates(matchCards, needCount)
      .filter(c => canBeatWinner(c, leadCard, winnerInfo, trumpSuit, currentLevel))
      .sort((a, b) => playPower(a) - playPower(b));
    if (beating.length > 0) {
      if (useCleanBeat) {
        const minPow = playPower(beating[0]);
        const cleanBeat = beating.find(play =>
          play.every(c => scoreOf(c) === 0 && !isCardHighProtect(c, trumpSuit, currentLevel)) &&
          playPower(play) - minPow <= 2
        );
        if (cleanBeat) return cleanBeat;
      }
      return beating[0];
    }

    const compareDump = (a, b) => scoreOf(a) - scoreOf(b) || powerOf(a) - powerOf(b);
    if (needCount === 1) return [stableFirst(matchCards, compareDump)];
    const dump = [...matchCards].sort(compareDump);
    return dump.slice(0, needCount);
  }

  const matchIdSet = new Set(matchCards.map(c => c.id));
  const others = hand.filter(c => !matchIdSet.has(c.id));
  if (matchCards.length === 0 && !leadIsMain && !partnerWin) {
    const mainOthers = others.filter(c => mainOf(c));
    const trumpBeat = listSameTypeCandidates(mainOthers, needCount)
      .filter(c => canBeatWinner(c, leadCard, winnerInfo, trumpSuit, currentLevel))
      .sort((a, b) => getPlayPower(a, trumpSuit, currentLevel) - getPlayPower(b, trumpSuit, currentLevel));
    if (trumpBeat.length > 0) {
      let chosenRuff = trumpBeat;
      if (enhanced) {
        // P0（消融正收益）：0 分墩中前盘避免拿 >= 5500 高主超毙，保底/抠底关键期保留大小王
        if (trickScore === 0 && hand.length > 6) {
          const lowRuff = chosenRuff.filter(play => play.every(c => cardPower(c) < 5500));
          if (lowRuff.length > 0) chosenRuff = lowRuff;
          else chosenRuff = [];
        }
        if (chosenRuff.length > 0 && needKouDiProtect && hand.length > 1) {
          const nonJoker = chosenRuff.filter(play => play.every(c => cardPower(c) < 9000));
          if (nonJoker.length > 0) chosenRuff = nonJoker;
          else if (trickScore === 0) chosenRuff = [];
        }
      } else if (needKouDiProtect && trickScore === 0) {
        const nonJoker = chosenRuff.find(play => play.every(c => cardPower(c) < 9000));
        if (nonJoker) return nonJoker;
      }
      if (chosenRuff.length > 0) return chosenRuff[0];
    }
  }

  const safeToDumpScore = partnerWin && (!enhanced || !oppMayRuffAfter());
  const pool = [...others].sort((a, b) => {
    const aMain = mainOf(a);
    const bMain = mainOf(b);
    if (aMain !== bMain) return aMain ? 1 : -1;
    const sDiff = safeToDumpScore
      ? scoreOf(b) - scoreOf(a)
      : scoreOf(a) - scoreOf(b);
    if (sDiff !== 0) return sDiff;
    return cardPower(a) - cardPower(b);
  });
  return [...matchCards, ...pool.slice(0, needCount - matchCards.length)];
}


function fastLeadPlay(hand, trumpSuit, currentLevel, pos = null, rolloutCtx = null) {
  if (!hand || hand.length === 0) return [];
  const queries = rolloutCtx && rolloutCtx.cardQueries;
  const cardPower = queries ? queries.power : c => getCardPower(c, trumpSuit, currentLevel);
  const mainOf = queries ? queries.main : c => isMainCard(c, trumpSuit, currentLevel);
  const scoreOf = queries ? queries.score : c => getCardScore(c.value);
  // 残局仅剩 2 张且含唯一 >= 9000 大王时，先出另一张保末墩抠底/保底
  if (hand.length === 2) {
    const jokers = hand.filter(c => cardPower(c) >= 9000);
    const nonJokers = hand.filter(c => cardPower(c) < 9000);
    if (jokers.length === 1 && nonJokers.length === 1) {
      return [nonJokers[0]];
    }
  }

  const enhanced = Boolean(rolloutCtx && rolloutCtx.enhanced);
  const knownVoids = rolloutCtx && rolloutCtx.knownVoids;
  const partnerPos = pos ? getPartnerPos(pos) : null;
  const oppSeats = pos ? SEAT_TURN_ORDER.filter(s => s !== pos && s !== partnerPos) : [];
  const isOppVoidSuit = (suit) => Boolean(
    knownVoids && oppSeats.some(s => knownVoids[s] && knownVoids[s].has(suit) && !(knownVoids[s].has('__main__')))
  );
  const amBanker = Boolean(
    rolloutCtx && pos && rolloutCtx.bankerPosition &&
    (pos === rolloutCtx.bankerPosition || isPartnerPos(pos, rolloutCtx.bankerPosition))
  );
  const simIdleScore = rolloutCtx ? (rolloutCtx.simIdleScore || 0) : 0;
  const needForBanker = Math.max(0, 120 - simIdleScore);

  // P0（消融正收益）：残局（hand <= 4）按「先出小保大」原则排序，避免贪心提前出 A/大对
  if (enhanced && hand.length <= 4) {
    const endBest = stableFirst(hand, (a, b) => {
      const aMain = mainOf(a) ? 1 : 0;
      const bMain = mainOf(b) ? 1 : 0;
      if (aMain !== bMain) return aMain - bMain;
      const aVoidRisk = (!aMain && isOppVoidSuit(a.suit)) ? 1 : 0;
      const bVoidRisk = (!bMain && isOppVoidSuit(b.suit)) ? 1 : 0;
      if (aVoidRisk !== bVoidRisk) return aVoidRisk - bVoidRisk;
      const sDiff = scoreOf(a) - scoreOf(b);
      if (sDiff !== 0) return sDiff;
      return cardPower(a) - cardPower(b);
    });
    return [endBest];
  }

  // 庄家队主牌较厚且对手未全断主、未过 120 分保底线时，优先用级牌清主
  if (rolloutCtx && pos && rolloutCtx.bankerPosition) {
    const oppsHaveTrump = !knownVoids || oppSeats.some(s => !(knownVoids[s] && knownVoids[s].has('__main__')));
    const trumps = hand.filter(c => mainOf(c));
    if (amBanker && oppsHaveTrump && trumps.length >= 10 && simIdleScore < 120 && hand.length > 4) {
      const strongTrump = trumps.find(c => {
        const p = cardPower(c);
        return p >= 7000 && p < 9000;
      });
      if (strongTrump) return [strongTrump];
    }
  }

  const nonMain = hand.filter(c => !mainOf(c));
  // 喂对家已知断门（且仍有主牌）的 0 分副牌
  if (knownVoids && partnerPos && knownVoids[partnerPos] && !(knownVoids[partnerPos].has('__main__'))) {
    const feedVoidCard = nonMain.find(c => scoreOf(c) === 0 && knownVoids[partnerPos].has(c.suit));
    if (feedVoidCard) return [feedVoidCard];
  }

  const safeNonMain = nonMain.filter(c => !isOppVoidSuit(c.suit));
  const leadPool = safeNonMain.length > 0 ? safeNonMain : nonMain;

  // P0（消融正收益）：闲家且距 120 差 <= 20 分时，优先领出安全有分副牌抢分（避开对手断门）
  if (enhanced && rolloutCtx && rolloutCtx.bankerPosition && !amBanker && needForBanker > 0 && needForBanker <= 20 && safeNonMain.length > 0) {
    const scoreNonMain = safeNonMain
      .filter(c => scoreOf(c) > 0)
      .sort((a, b) => cardPower(b) - cardPower(a));
    if (scoreNonMain.length > 0) return [scoreNonMain[0]];
  }

  const groups = groupIdenticalCards(leadPool);
  const strongMulti = groups
    .filter(g => g.length >= 2 && (VALUE_RANK[g[0].value] || 0) >= VALUE_RANK.Q)
    .sort((a, b) => b.length - a.length || getCardPower(b[0], trumpSuit, currentLevel) - getCardPower(a[0], trumpSuit, currentLevel));
  if (strongMulti.length > 0) {
    const multiPlay = strongMulti[0].slice(0, Math.min(3, strongMulti[0].length));
    if (validateLead(multiPlay).ok) return multiPlay;
  }

  const ace = leadPool.find(c => c.value === 'A');
  if (ace) return [ace];

  const best = stableFirst(hand, (a, b) => {
    const aMain = mainOf(a) ? 1 : 0;
    const bMain = mainOf(b) ? 1 : 0;
    if (aMain !== bMain) return aMain - bMain;
    const aVoidRisk = (!aMain && isOppVoidSuit(a.suit)) ? 1 : 0;
    const bVoidRisk = (!bMain && isOppVoidSuit(b.suit)) ? 1 : 0;
    if (aVoidRisk !== bVoidRisk) return aVoidRisk - bVoidRisk;
    return scoreOf(a) - scoreOf(b) || cardPower(a) - cardPower(b);
  });
  return [best];
}


function selectRolloutCandidates(evaluated, player, memory, gs, maxCount) {
  const roundPlays = Array.isArray(gs.roundPlays) ? gs.roundPlays : [];
  if (roundPlays.length > 0 || evaluated.length <= maxCount) {
    return evaluated.slice(0, maxCount);
  }

  const picked = [];
  const pickedSet = new Set();
  const addItem = (item) => {
    if (!item || pickedSet.has(item) || picked.length >= maxCount) return;
    pickedSet.add(item);
    picked.push(item);
  };

  // 先保留启发式前 3 名
  for (let i = 0; i < Math.min(3, evaluated.length); i++) addItem(evaluated[i]);

  const { trumpSuit, currentLevel } = gs;
  const partnerPos = getPartnerPos(player.position);
  const selectors = [
    item => isMainCard(item.cand.cards[0], trumpSuit, currentLevel),
    item => item.cand.cards.length >= 2,
    item => {
      const c0 = item.cand.cards[0];
      return !isMainCard(c0, trumpSuit, currentLevel) && item.cardScore === 0 &&
        partnerPos && memory.knownVoids[partnerPos] && memory.knownVoids[partnerPos].has(c0.suit) &&
        !memory.knownVoids[partnerPos].has('__main__');
    },
    item => !isMainCard(item.cand.cards[0], trumpSuit, currentLevel) && item.cand.cards.length === 1 && item.cardScore === 0,
    item => !!(item.beatInfo && item.beatInfo.isMasterCard)
  ];

  for (const pred of selectors) {
    if (picked.length >= maxCount) break;
    const found = evaluated.find(item => !pickedSet.has(item) && pred(item));
    if (found) addItem(found);
  }

  for (const item of evaluated) {
    if (picked.length >= maxCount) break;
    addItem(item);
  }
  return picked;
}

/**
 * 第五层：约束蒙特卡洛前瞻推演（PIMC Rollout）
 */

function runPimcRollout(topEvaluated, player, gs, memory, situation, remainingActors, options = {}) {
  if (resolveStage90Flags(gs, options).fastRolloutEngine) {
    const _r = require('./fast-rollout').runFastKernelRollout(topEvaluated, player, gs, memory, options);
    if (_r) return _r;
  }
  if (topEvaluated.length <= 1 || memory.unknownCards.length === 0) {
    return { worldsUsed: 0, scores: new Map() };
  }

  const algoVersion = resolveAlgoVersion(options);
  const { useV1, useV3, useP0, useP1, useValueNet, valueNetAlpha, useBottomVsScore, usePimcDynamic, lateOnlyMaxHand } = getAlgoFlags(algoVersion);
  // V5-B: 从 options 中解析 weights（默认 DEFAULT_V5_WEIGHTS）
  const W = options.weights || DEFAULT_V5_WEIGHTS;
  const valueModel = useValueNet ? loadValueModel() : null;
  const handLen = (player.hand || []).length;
  const lateActive = !lateOnlyMaxHand || handLen <= lateOnlyMaxHand;
  const effUseBottomVsScore = useBottomVsScore && lateActive;
  const effUsePimcDynamic = usePimcDynamic && lateActive;
  // V5-B: 计算动态权衡（只算一次，供内层循环复用）
  let dynamicTradeoff = null;
  if (effUsePimcDynamic && effUseBottomVsScore) {
    dynamicTradeoff = computeBottomVsScoreTradeoff(player, gs, memory, situation, W);
    // v5-b-late 后盘闸门：q1 且无大王底牌时跳过动态覆盖，直接走基线 v5 逻辑
    if (lateOnlyMaxHand > 0 && dynamicTradeoff.quadrantLabel === 'q1' && (memory.bottomBigJokers || 0) === 0) {
      dynamicTradeoff = null;
    }
  }
  const baseWorlds = Number.isFinite(Number(options.worldCount)) ? Math.max(1, Number(options.worldCount)) : WORLD_COUNT;
  const maxThinkMs = Number.isFinite(Number(options.maxThinkMs)) ? Math.max(1, Number(options.maxThinkMs)) : MAX_THINK_MS;
  const { trumpSuit, currentLevel } = gs;
  const rng = createSeededRng(hashPublicState(player, gs, memory));
  const isEndgame = handLen <= 6;
  const isConsistentEndgame = isEndgame && memory.unknownCards.length <= (handLen * 3 + 14);
  const allowDouble = useV3 && isEndgame && maxThinkMs > 12;
  const maxWorlds = allowDouble
    ? ((useP1 && handLen <= 5 && memory.unknownCards.length <= 20)
      ? 48
      : (isConsistentEndgame ? (memory.bottomBigJokers > 0 ? Math.min(36, baseWorlds * 2) : Math.min(28, baseWorlds * 2)) : Math.min(24, baseWorlds * 2)))
    : baseWorlds;
  const maxTricks = isEndgame ? (player.hand || []).length : LOOKAHEAD_TRICKS;

  // One invocation owns all facts; sampled worlds retain these card identities.
  const facts = new Map();
  const fact = card => {
    let row = facts.get(card);
    if (!row) {
      const main = isMainCard(card, trumpSuit, currentLevel);
      row = [getCardPower(card, trumpSuit, currentLevel), main, getCardScore(card.value), main ? '__main__' : card.suit];
      facts.set(card, row);
    }
    return row;
  };
  const cardQueries = { power: c => fact(c)[0], main: c => fact(c)[1], score: c => fact(c)[2], bucket: c => fact(c)[3] };

  const accum = new Map();
  for (const item of topEvaluated) {
    accum.set(item, { totalValue: 0, trick1Wins: 0, scoreSum: 0, count: 0 });
  }

  const startMs = Date.now();
  let worldsUsed = 0;

  for (let w = 0; w < maxWorlds; w++) {
    if (w > 0 && (Date.now() - startMs) >= maxThinkMs) break;
    const world = sampleWorldHands(memory.unknownCards, player, remainingActors, memory, trumpSuit, currentLevel, rng);
    worldsUsed++;

    const visibleBottom = Array.isArray(gs.visibleBottomCards) ? gs.visibleBottomCards : world.simBottom;
    const bottomScore = visibleBottom.reduce((s, c) => s + getCardScore(c.value), 0);
    const bottomBigJokers = visibleBottom.filter(c => c.jokerType === 'big').length;

    for (const item of topEvaluated) {
      // 复制各家手牌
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

      // 第一墩：从当前轮次接着模拟
      const rolloutCtx = {
        cardQueries,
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

      // 后续前瞻墩次
      let curLeader = lastWinnerPos;
      for (let t = 1; t < maxTricks; t++) {
        if ((simHands[player.position] || []).length === 0) break;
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

      let worldValue;
      const finishedAll = (simHands[player.position] || []).length === 0;
      if (finishedAll) {
        const lastIsBanker = gs.bankerPosition
          ? (lastWinnerPos === gs.bankerPosition || isPartnerPos(gs.bankerPosition, lastWinnerPos))
          : false;
        const kouDi = !lastIsBanker;
        const finalIdle = kouDi ? simIdleScore + bottomScore : simIdleScore;
        worldValue = evaluateTerminalPayoff(finalIdle, kouDi, bottomBigJokers, situation.amBankerTeam) + myTeamScoreGain * 0.35;
      } else {
        const remainMasterBonus = (simHands[player.position] || []).reduce((s, c) => {
          const p = getCardPower(c, trumpSuit, currentLevel);
          if (p >= 9000) return s + 6;
          if (p >= 7000) return s + 3.5;
          if (p >= 5000) return s + 1.5;
          return s;
        }, 0);

        // V5-B: 动态 PIMC 叶节点估值（复用外层已计算的 flags/tradeoff，避免重复计算）
        let heurVal;
        if (effUsePimcDynamic && dynamicTradeoff) {
          const scoreCoeff = 0.75 + 0.45 * clamp(0.4, 1.6, dynamicTradeoff.dynamicScoreStakes);
          const masterCoeff = lateOnlyMaxHand > 0
            ? clamp(0.65, 1.35, dynamicTradeoff.bottomProtectWeight)
            : clamp(0.5, 2.2, dynamicTradeoff.bottomProtectWeight);
          heurVal = myTeamScoreGain * scoreCoeff + remainMasterBonus * masterCoeff + (firstTrickWon ? 4 : -2);
        } else {
          heurVal = myTeamScoreGain * 1.15 + remainMasterBonus + (firstTrickWon ? 4 : -2);
        }

        if (valueModel) {
          const myPos = player.position;
          const partnerPos = getPartnerPos(myPos);
          let knownVoidOppCount = 0;
          for (const p of SEAT_TURN_ORDER) {
            if (p === myPos || p === partnerPos) continue;
            if (memory.knownVoids[p]) knownVoidOppCount += memory.knownVoids[p].size;
          }
          const isNextLeaderMyTeam = (curLeader === myPos || curLeader === partnerPos) ? 1 : 0;
          const feats = extractStateFeatures({
            hand: simHands[myPos] || [],
            trumpSuit,
            currentLevel,
            isBankerTeam: situation.amBankerTeam ? 1 : 0,
            idleScore: simIdleScore,
            remainingOutsideScore: memory.remainingOutsideScore,
            bottomBigJokers,
            knownVoidOppCount,
            isNextLeaderMyTeam
          });
          const nnVal = predictValue(feats, valueModel);
          if (valueNetAlpha >= 1.0) {
            worldValue = nnVal * 0.5 + myTeamScoreGain * 0.5;
          } else {
            worldValue = heurVal * (1 - valueNetAlpha) + (nnVal * 0.45 + myTeamScoreGain * 0.65) * valueNetAlpha;
          }
        } else {
          worldValue = heurVal;
        }
      }

      const stat = accum.get(item);
      stat.totalValue += worldValue;
      if (firstTrickWon) stat.trick1Wins++;
      stat.scoreSum += myTeamScoreGain;
      stat.count++;
    }
  }

  return { worldsUsed, scores: accum };
}


module.exports = {
  analyzeScoreSituation,
  buildPublicMemory,
  computeBottomVsScoreTradeoff,
  fastFollowPlay,
  fastLeadPlay,
  runPimcRollout,
  sampleWorldHands,
  selectRolloutCandidates
};
