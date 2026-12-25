// 攉龙 AI 领出评分/甩牌决策与候选评估（Stage 93 从 hint-ai.js 原样搬移，不改逻辑）
'use strict';
const {
  SUITS,
  VALUE_RANK,
  isMainCard,
  getCardScore,
  getCardPower,
  getPlayType,
  getPlayPower,
  validateLead
} = require('../rules');
const aiTactics = require('../ai-tactics');
const aiSafeLead = require('./safe-lead.js');
const { DEFAULT_V5_WEIGHTS, SEAT_TURN_ORDER, STAGE90_LEAD_TACTICS_WEIGHT, breaksIntactPair, breaksTractorStructure, calcFollowLoseCost, canBeatWinner, clamp, computeEndgamePlan, countGuaranteedTricks, countOppsWithTrump, estimateBeatProbability, findCurrentRoundWinner, getAlgoFlags, getBucket, getEffectiveSuit, getPartnerPos, groupIdenticalCards, hypergeomAtLeastOne, isCardHighProtect, isPartnerPlay, isPartnerPos, isSoleBossTrumpPlay, listSameTypeCandidates, removeCardsFromHand, ruffCardPowerPenalty, strictlyBeats } = require('./card-utils.js');
const { computeBottomVsScoreTradeoff } = require('./follow-strategy.js');
const { generateMinimaxMoves } = require('./legacy-endgame.js');

function readEnvNumber(name, fallback) {
  const raw = process && process.env ? process.env[name] : undefined;
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

const FOLLOW_RUFF_PARTNER_VOID_BONUS = readEnvNumber('HUOLONG_FOLLOW_RUFF_PARTNER_VOID_BONUS', 12);
const SMART_LEAD_ENEMY_VOID_PENALTY = readEnvNumber('HUOLONG_SMART_LEAD_ENEMY_VOID_PENALTY', 16);

function generateCandidates(player, gs, memory, algoVersion = 'v5') {
  const { useV1, useV2, useP2 } = getAlgoFlags(algoVersion);
  const { trumpSuit, currentLevel } = gs;
  const hand = player.hand || [];
  const roundPlays = Array.isArray(gs.roundPlays) ? gs.roundPlays : [];
  const suitCounts = { spade: 0, heart: 0, diamond: 0, club: 0 };
  let trumpCountInHand = 0;
  for (const c of hand) {
    if (isMainCard(c, trumpSuit, currentLevel)) {
      trumpCountInHand++;
    } else if (suitCounts[c.suit] !== undefined) {
      suitCounts[c.suit]++;
    }
  }
  const isMasterK = (c) => {
    if (!useV2 || c.value !== 'K' || isMainCard(c, trumpSuit, currentLevel)) return false;
    const remainSuit = (memory && memory.unknownByBucket && memory.unknownByBucket[c.suit]) || [];
    return !remainSuit.some(u => u.value === 'A');
  };

  if (roundPlays.length === 0) {
    const candidates = [];
    const seenKeys = new Map();
    const groups = groupIdenticalCards(hand);
    for (const grp of groups) {
      for (let len = 1; len <= Math.min(3, grp.length); len++) {
        const cards = grp.slice(0, len);
        const key = cards.map(c => c.id).sort().join(',');
        if (!seenKeys.has(key)) {
          const item = { cards, kind: len > 1 ? 'lead_multi' : 'lead_single' };
          seenKeys.set(key, item);
          candidates.push(item);
        }
      }
    }
    if (useP2 && trumpCountInHand >= 8) {
      // P2（消融正收益）：首出「建门」候选（副牌门 >= 5 张且含 A/K，主牌 >= 8 张）
      for (const s of SUITS) {
        if (s === trumpSuit || suitCounts[s] < 5) continue;
        const suitCards = hand.filter(c => !isMainCard(c, trumpSuit, currentLevel) && c.suit === s);
        if (suitCards.some(c => c.value === 'A' || c.value === 'K')) {
          const minCard = [...suitCards].sort((a, b) =>
            getCardScore(a.value) - getCardScore(b.value) ||
            getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel)
          )[0];
          if (minCard) {
            const existing = seenKeys.get(minCard.id);
            if (existing) {
              if (existing.kind === 'lead_single') existing.kind = 'establish';
              existing.establishLen = suitCounts[s];
            } else {
              candidates.push({ cards: [minCard], kind: 'establish', establishLen: suitCounts[s] });
            }
          }
        }
      }
    }
    return candidates.filter(c => c && Array.isArray(c.cards) && validateLead(c.cards).ok);
  }

  const leadCards = roundPlays[0].cards;
  const needCount = Math.min(leadCards.length, hand.length);
  const leadCard = leadCards[0];
  const leadIsMain = isMainCard(leadCard, trumpSuit, currentLevel);
  const leadBucket = leadIsMain ? '__main__' : leadCard.suit;

  const matchCards = hand.filter(c => getBucket(c, trumpSuit, currentLevel) === leadBucket);
  const winnerInfo = findCurrentRoundWinner(roundPlays, trumpSuit, currentLevel);
  const partnerWinning = isPartnerPlay(winnerInfo.play, player);

  const candidates = [];
  const seenKeys = new Set();
  const pushCand = (cards, kind) => {
    if (!cards || cards.length !== needCount) return;
    const key = cards.map(c => c.id).sort().join(',');
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    candidates.push({ cards, kind });
  };

  if (matchCards.length >= needCount) {
    // 1. 合法压牌候选（最小、中段、最大防反压）
    const beating = listSameTypeCandidates(matchCards, needCount)
      .filter(c => canBeatWinner(c, leadCard, winnerInfo, trumpSuit, currentLevel))
      .sort((a, b) => getPlayPower(a, trumpSuit, currentLevel) - getPlayPower(b, trumpSuit, currentLevel));
    if (beating.length > 0) {
      pushCand(beating[0], 'beat_min');
      if (useV1) {
        const cleanBeating = beating.filter(play => play.every(c => getCardScore(c.value) === 0));
        if (cleanBeating.length > 0 && cleanBeating[0] !== beating[0]) {
          pushCand(cleanBeating[0], 'beat_clean_min');
        }
      }
      if (beating.length > 2) pushCand(beating[Math.floor(beating.length / 2)], 'beat_mid');
      if (beating.length > 1) pushCand(beating[beating.length - 1], 'beat_top');
    }

    // 2. 顺分组合（队友领先或想送分验证；V2 优先保留绝顶 K 先顺 10）
    const feedSorted = [...matchCards].sort((a, b) => {
      const sDiff = getCardScore(b.value) - getCardScore(a.value);
      if (sDiff !== 0) return sDiff;
      if (useV2) {
        const mkDiff = (isMasterK(a) ? 1 : 0) - (isMasterK(b) ? 1 : 0);
        if (mkDiff !== 0) return mkDiff;
      }
      return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
    });
    pushCand(feedSorted.slice(0, needCount), 'feed_score');

    // 3. 稳健垫小非分牌（V1 优先保大牌、清短门、再不拆小对）
    const grpSizes = new Map();
    for (const grp of groupIdenticalCards(matchCards)) {
      for (const c of grp) grpSizes.set(c.id, grp.length);
    }
    const dumpClean = [...matchCards].sort((a, b) => {
      const sDiff = getCardScore(a.value) - getCardScore(b.value);
      if (sDiff !== 0) return sDiff;
      if (useV1) {
        const hDiff = (isCardHighProtect(a, trumpSuit, currentLevel) ? 1 : 0) - (isCardHighProtect(b, trumpSuit, currentLevel) ? 1 : 0);
        if (hDiff !== 0) return hDiff;
        const lenA = isMainCard(a, trumpSuit, currentLevel) ? 99 : (suitCounts[a.suit] || 99);
        const lenB = isMainCard(b, trumpSuit, currentLevel) ? 99 : (suitCounts[b.suit] || 99);
        if (lenA !== lenB) return lenA - lenB;
      }
      const gDiff = (grpSizes.get(a.id) || 1) - (grpSizes.get(b.id) || 1);
      if (gDiff !== 0) return gDiff;
      return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
    });
    pushCand(dumpClean.slice(0, needCount), 'dump_small');

    // 4. 按原牌力顺序垫小（保留兼容）
    const dumpPlain = [...matchCards].sort((a, b) => {
      const sDiff = getCardScore(a.value) - getCardScore(b.value);
      if (sDiff !== 0) return sDiff;
      return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
    });
    pushCand(dumpPlain.slice(0, needCount), 'dump_small');

    // 若非单张且队友未领先时也尝试出大牌保驾（仅防对手低分领先情况）
    if (partnerWinning && needCount === 1) {
      const nonScoreSmall = matchCards
        .filter(c => getCardScore(c.value) === 0)
        .sort((a, b) => getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel));
      if (nonScoreSmall.length > 0) pushCand([nonScoreSmall[0]], 'safe_nonscore');
    }
    return candidates;
  }

  // 同门不足：先出完 matchCards，其余从 otherCards 补充
  const matchIdSet = new Set(matchCards.map(c => c.id));
  const otherCards = hand.filter(c => !matchIdSet.has(c.id));
  const needMore = needCount - matchCards.length;

  // 完全缺门副牌：可出主牌成牌型毙牌
  if (matchCards.length === 0 && !leadIsMain) {
    const mainOthers = otherCards.filter(c => isMainCard(c, trumpSuit, currentLevel));
    const trumpBeating = listSameTypeCandidates(mainOthers, needCount)
      .filter(c => canBeatWinner(c, leadCard, winnerInfo, trumpSuit, currentLevel))
      .sort((a, b) => getPlayPower(a, trumpSuit, currentLevel) - getPlayPower(b, trumpSuit, currentLevel));
    if (trumpBeating.length > 0) {
      pushCand(trumpBeating[0], 'ruff_min');
      if (trumpBeating.length > 1) pushCand(trumpBeating[trumpBeating.length - 1], 'ruff_top');
    }
  }

  // 垫分组合
  const padFeed = [...otherCards].sort((a, b) => {
    const aMain = isMainCard(a, trumpSuit, currentLevel);
    const bMain = isMainCard(b, trumpSuit, currentLevel);
    if (aMain !== bMain) return aMain ? 1 : -1;
    const sDiff = getCardScore(b.value) - getCardScore(a.value);
    if (sDiff !== 0) return sDiff;
    if (useV2) {
      const mkDiff = (isMasterK(a) ? 1 : 0) - (isMasterK(b) ? 1 : 0);
      if (mkDiff !== 0) return mkDiff;
    }
    return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
  });
  pushCand([...matchCards, ...padFeed.slice(0, needMore)], 'pad_score');

  // 垫非主非分小牌（V1 优先保大牌、清短门造断门、再不拆小对）
  const grpSizes = new Map();
  for (const grp of groupIdenticalCards(otherCards)) {
    for (const c of grp) grpSizes.set(c.id, grp.length);
  }
  const padDump = [...otherCards].sort((a, b) => {
    const aMain = isMainCard(a, trumpSuit, currentLevel);
    const bMain = isMainCard(b, trumpSuit, currentLevel);
    if (aMain !== bMain) return aMain ? 1 : -1;
    const sDiff = getCardScore(a.value) - getCardScore(b.value);
    if (sDiff !== 0) return sDiff;
    if (useV1) {
      const hDiff = (isCardHighProtect(a, trumpSuit, currentLevel) ? 1 : 0) - (isCardHighProtect(b, trumpSuit, currentLevel) ? 1 : 0);
      if (hDiff !== 0) return hDiff;
      const lenA = aMain ? 99 : (suitCounts[a.suit] || 99);
      const lenB = bMain ? 99 : (suitCounts[b.suit] || 99);
      if (lenA !== lenB) return lenA - lenB;
    }
    const gDiff = (grpSizes.get(a.id) || 1) - (grpSizes.get(b.id) || 1);
    if (gDiff !== 0) return gDiff;
    return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
  });
  pushCand([...matchCards, ...padDump.slice(0, needMore)], 'pad_small');

  return candidates;
}


function evaluateCandidateAnalytically(cand, player, gs, memory, situation, remainingActors, algoVersion = 'v5', weights = null, tradeoff = null, stage90 = null) {
  const W = weights || DEFAULT_V5_WEIGHTS;
  const { useV1, useV2, useV3, useP1, useP2, useC, useBottomVsScore, useTrumpProtect, lateOnlyMaxHand } = getAlgoFlags(algoVersion);
  const lateActive = !lateOnlyMaxHand || (player.hand && player.hand.length <= lateOnlyMaxHand);
  const useStage89Tactics = !!(useC && useP2);
  const effUseBottomVsScore = useBottomVsScore && lateActive;
  const effUseTrumpProtect = useTrumpProtect && lateActive;
  const { trumpSuit, currentLevel } = gs;
  const hand = player.hand || [];
  const roundPlays = Array.isArray(gs.roundPlays) ? gs.roundPlays : [];
  const isLead = roundPlays.length === 0;
  const cards = cand.cards;
  const cardScore = cards.reduce((s, c) => s + getCardScore(c.value), 0);

  // 统计手牌花色与牌型结构（用于造断门、保护三张/大对子）
  const handGroups = groupIdenticalCards(hand);
  const cardGrpLen = Math.max(...cards.map(c => {
    const g = handGroups.find(grp => grp.some(x => x.id === c.id));
    return g ? g.length : 1;
  }));
  const isMain0 = isMainCard(cards[0], trumpSuit, currentLevel);
  const rank0 = VALUE_RANK[cards[0].value] || 0;
  const cPow0 = getCardPower(cards[0], trumpSuit, currentLevel);
  let splitPenalty = 0;
  if (cards.length === 1 && cardGrpLen >= 2) {
    if (isMain0) {
      if (cardGrpLen >= 3) {
        splitPenalty = cPow0 >= 7000 ? 26 : (cPow0 >= 5500 ? 18 : 12);
      } else {
        splitPenalty = cPow0 >= 7000 ? 14 : (cPow0 >= 5500 ? 9 : (cPow0 >= 5010 ? 7 : 4));
      }
    } else {
      if (cardGrpLen >= 3) {
        splitPenalty = rank0 >= VALUE_RANK.Q ? 22 : (rank0 >= VALUE_RANK.J ? 12 : 8);
      } else {
        splitPenalty = rank0 >= VALUE_RANK.Q ? 11 : (rank0 >= VALUE_RANK.J ? 5 : 2);
      }
    }
  }
  const legacySplitPenalty = splitPenalty;
  const s90Tactics = !!(stage90 && stage90.enableTactics);
  const s90FollowRuff = stage90 && stage90.tacticsFollowRuff !== undefined ? !!stage90.tacticsFollowRuff : s90Tactics;
  const s90Threshold = stage90 && stage90.tacticsThreshold !== undefined ? !!stage90.tacticsThreshold : s90Tactics;
  const s90LeadThrow = stage90 && stage90.tacticsLeadThrow !== undefined ? !!stage90.tacticsLeadThrow : s90Tactics;
  const s90SmartLead = stage90 && stage90.tacticsSmartLead !== undefined ? !!stage90.tacticsSmartLead : s90Tactics;
  const s90SafeLead = !!(stage90 && stage90.tacticsSafeLead);
  const s90EndgameHeur = stage90 && stage90.tacticsEndgameHeur !== undefined ? !!stage90.tacticsEndgameHeur : s90Tactics;
  // 审计修复②：legacyLeadBonus 消融开关——仅 s90 战术开启时允许归零旧领出侧重叠项（V2 递刀 +8 / V3 清主 +12），
  // 保护 v1~v4 纯旧启发式路径不受开关影响；默认（未传或 true）保持现状，不改默认行为
  const legacyLeadActive = !(s90Tactics || s90LeadThrow)
    ? true
    : (stage90 && stage90.legacyLeadBonus !== undefined ? !!stage90.legacyLeadBonus : true);
  let stage90SplitAdjust = 0;
  if (s90FollowRuff) {
    splitPenalty = 0;
    if (cards.length === 1 && cardGrpLen >= 2) {
      const isHighOrTrumpPair = isMain0
        ? (cPow0 >= 5500 || rank0 >= VALUE_RANK.Q)
        : (rank0 >= VALUE_RANK.Q);
      stage90SplitAdjust = isHighOrTrumpPair
        ? aiTactics.SPLIT_HIGH_OR_TRUMP_PAIR
        : aiTactics.SPLIT_SIDE_SMALL_PAIR;
      // SPLIT_* 常量粒度较粗（低主对与副A对同档时会打平），用旧 splitPenalty 的 1% 作同档微调，保留 Stage89 “优先拆小主对而非副A对”的排序
      stage90SplitAdjust -= legacySplitPenalty * 0.01;
    } else if (cards.length >= 2 && breaksTractorStructure(cards, hand, trumpSuit, currentLevel)) {
      stage90SplitAdjust = aiTactics.SPLIT_TRACTOR - legacySplitPenalty * 0.01;
    }
  }

  const trumpCountInHand = hand.filter(c => isMainCard(c, trumpSuit, currentLevel)).length;
  const suitCounts = { spade: 0, heart: 0, diamond: 0, club: 0 };
  for (const c of hand) {
    if (!isMainCard(c, trumpSuit, currentLevel) && suitCounts[c.suit] !== undefined) {
      suitCounts[c.suit]++;
    }
  }

  let effWinnerIsTeam;
  let effType;
  let effIsMain;
  let effPower;
  let effBucket;
  let leadBucket;
  let actionLabel;
  let reason;
  let strictBeat = false;
  let prevTeamWinning = false;
  let partnerStable = false;
  let prevWinnerShared = null;
  let leadIsMainCurrent = false;
  const playCtx = { trumpSuit, currentLevel, leadCards: roundPlays.length > 0 ? roundPlays[0].cards : null };

  if (isLead) {
    effWinnerIsTeam = true;
    effType = getPlayType(cards);
    effIsMain = isMainCard(cards[0], trumpSuit, currentLevel);
    effPower = getPlayPower(cards, trumpSuit, currentLevel);
    effBucket = effIsMain ? '__main__' : cards[0].suit;
    leadBucket = effBucket;
  } else {
    const leadCard = roundPlays[0].cards[0];
    leadIsMainCurrent = isMainCard(leadCard, trumpSuit, currentLevel);
    leadBucket = leadIsMainCurrent ? '__main__' : leadCard.suit;
    const prevWinner = findCurrentRoundWinner(roundPlays, trumpSuit, currentLevel);
    prevWinnerShared = prevWinner;
    prevTeamWinning = isPartnerPlay(prevWinner.play, player);
    strictBeat = strictlyBeats(cards, prevWinner.play.cards, playCtx);

    if (prevTeamWinning) {
      const oppsAfter = remainingActors.filter(pos => !isPartnerPos(player.position, pos));
      const prevIsBig = (!prevWinner.isMain && prevWinner.power >= VALUE_RANK.A) ||
        (prevWinner.isMain && prevWinner.power >= 8000);
      partnerStable = oppsAfter.length === 0 || prevIsBig;
    }

    if (strictBeat) {
      effWinnerIsTeam = true;
      effType = getPlayType(cards);
      effIsMain = isMainCard(cards[0], trumpSuit, currentLevel);
      effPower = getPlayPower(cards, trumpSuit, currentLevel);
      effBucket = effIsMain ? '__main__' : cards[0].suit;
    } else {
      effWinnerIsTeam = prevTeamWinning;
      effType = prevWinner.type;
      effIsMain = prevWinner.isMain;
      effPower = prevWinner.power;
      effBucket = effIsMain ? '__main__' : leadCard.suit;
    }
  }

  const beatInfo = estimateBeatProbability(
    { effType, effIsMain, effPower, effBucket, leadBucket },
    remainingActors,
    player.position,
    memory,
    trumpSuit,
    currentLevel
  );

  // 若目前对手领先且我未压过，但我方被压视角看是 0 赢率（或由后位队友补救）
  const myTeamLeadsNow = effWinnerIsTeam;
  const teamWinProb = myTeamLeadsNow
    ? clamp(0, 1, 1 - beatInfo.oppBeatProb)
    : clamp(0, 1, beatInfo.partnerBeatProb * (1 - beatInfo.oppBeatProb * 0.5));

  const totalTrickScore = memory.tableScore + cardScore;
  const isEndgame = hand.length <= 6;
  let endgamePlan = null;
  // 残局 3~6 手多步规划仅接入 v5 及后续版本；历史版本保持既有基线口径以免破坏版本链对照
  if (useC && useP2 && hand.length >= 2 && hand.length <= 6) {
    if (!memory._endgamePlan) {
      memory._endgamePlan = computeEndgamePlan(player, gs, memory, situation);
    }
    endgamePlan = memory._endgamePlan;
  }

  // V5-B: 动态权衡保底与保分（复用第1247行已解构的 flags）
  let dynamicTradeoff = tradeoff;
  if (effUseBottomVsScore && !dynamicTradeoff) {
    dynamicTradeoff = computeBottomVsScoreTradeoff(player, gs, memory, situation, W);
  }
  // v5-b-late 后盘闸门：q1 且无大王底牌时跳过动态覆盖，直接走基线 v5 逻辑
  if (lateOnlyMaxHand > 0 && dynamicTradeoff && dynamicTradeoff.quadrantLabel === 'q1' && (memory.bottomBigJokers || 0) === 0) {
    dynamicTradeoff = null;
  }

  const needKouDiProtect = situation.mode === 'idle_locked_seek_koudi' ||
    situation.mode === 'idle_desperate_koudi' ||
    situation.mode === 'banker_protect_bottom' ||
    situation.mode === 'banker_locked';

  // 分值战略权重：V5-B 使用动态权衡，否则沿用硬阶跃
  let scoreStakes;
  if (effUseBottomVsScore && dynamicTradeoff) {
    scoreStakes = dynamicTradeoff.dynamicScoreStakes;
  } else {
    scoreStakes = situation.mode === 'idle_chase_120' || situation.mode === 'banker_defend_120'
      ? W.scoreStakesChase
      : (situation.mode === 'banker_blowout_hunt' ? 1.45 : (needKouDiProtect ? W.scoreStakesKouDi : 1.0));
  }

  // 主牌/大牌消耗成本（V5-B 动态调节）
  let bottomProtectWeight = needKouDiProtect ? 1.0 : 0;
  if (effUseBottomVsScore && dynamicTradeoff) {
    bottomProtectWeight = clamp(W.bottomProtectWeightMin || 0.35, W.bottomProtectWeightMax || 2.20, dynamicTradeoff.bottomProtectWeight);
  }
  const stage90Urgency = s90Threshold && stage90 && Number.isFinite(Number(stage90.urgency))
    ? Number(stage90.urgency)
    : 1;
  const stage90BottomFactor = clamp(0.5, 1.5, 2 - stage90Urgency);
  if (s90Threshold && stage90Urgency !== 1) {
    scoreStakes *= stage90Urgency;
    bottomProtectWeight *= stage90BottomFactor;
  }
  const baseSpendCost = cards.reduce((cost, c) => {
    const p = getCardPower(c, trumpSuit, currentLevel);
    let highCost, lowCost;
    if (p >= 10000) { highCost = 42; lowCost = 28; }
    else if (p >= 9000) { highCost = 32; lowCost = 22; }
    else if (p >= 8000) { highCost = 24; lowCost = 16; }
    else if (p >= 7000) { highCost = 17; lowCost = 12; }
    else if (p >= 5500) { highCost = 12; lowCost = 8; }
    else if (p >= 5000) { highCost = 7; lowCost = 4.5; }
    else if (c.value === 'A') return cost + 7.5;
    else if (c.value === 'K') return cost + 4.5;
    else if (c.value === 'Q') return cost + 2.5;
    else return cost + 0.4;

    // V5-B: 情形B动态调节，确保护主权重越高大王成本越高（t 强制 clamp 到 [0,1] 防外推）
    if (effUseBottomVsScore && dynamicTradeoff) {
      const t = clamp(0, 1, (bottomProtectWeight - (W.bottomProtectWeightMin || 0.35)) / ((W.bottomProtectWeightMax || 2.20) - (W.bottomProtectWeightMin || 0.35)));
      return cost + Math.round(lowCost + (highCost - lowCost) * t);
    }
    return cost + (needKouDiProtect ? highCost : lowCost);
  }, 0);
  const cardSpendCost = (cards.length >= 2 && effIsMain) ? baseSpendCost * 1.65 : baseSpendCost;

  let utility = 0;
  let expectedScoreGain = 0;
  let partnerNoScoreSignal = false;
  let lastOppHasScoreProb = 0;
  let partnerHasScoreProb = 0;

  if (isLead) {
    // 期望得分/控场：低被压率高价值牌领出
    const winProb = 1 - beatInfo.oppBeatProb;
    const expectedKeep = winProb * (cardScore * scoreStakes + 8) - (1 - winProb) * (cardScore * 1.6 * scoreStakes);
    expectedScoreGain = expectedKeep;
    utility += expectedKeep - splitPenalty;

    if (cards.length >= 2 && !effIsMain) {
      // 副牌大对子/大三张（或绝顶对子）才抢节奏；小/中非绝顶副牌对子严禁首出送双倍分
      const leadRank = VALUE_RANK[cards[0].value] || 0;
      if (leadRank >= VALUE_RANK.Q || beatInfo.isMasterCard) {
        utility += 16 + cards.length * 4 + (beatInfo.isMasterCard ? 12 : 0);
      } else {
        utility -= 12 + beatInfo.oppBeatProb * 18;
      }
    } else if (cards.length === 1 && !effIsMain) {
      if (beatInfo.isMasterCard) {
        utility += 18 + (cardScore > 0 ? 4 : 6);
      } else if (cards[0].value === 'A') {
        utility += 15 * (1 - beatInfo.oppBeatProb);
      } else if (cardScore === 0) {
        // 清理短门小副牌造断门
        const suitLen = suitCounts[cards[0].suit] || 0;
        if (trumpCountInHand >= 8 && suitLen <= 2) utility += W.endLeadSmallBonus;
        else utility += 3;
      } else {
        // 裸出副牌分牌（如 5/10/K）风险极大
        utility -= 10 + beatInfo.oppBeatProb * 18;
      }
    } else {
      // 主动领出主牌：V2 角色感知清主（对手全断主停止拉主；庄家强主稳健清主；闲家慎拉主）
      const oppsWithTrump = useV2 ? countOppsWithTrump(player, memory) : 2;
      if (useV2 && oppsWithTrump === 0) {
        utility -= 22 + cardSpendCost * 0.5;
      } else if (useV2 && situation.amBankerTeam) {
        if (trumpCountInHand >= 11 && beatInfo.isMasterCard && !needKouDiProtect) utility += 6;
        else utility -= cardSpendCost * 0.55;
      } else if (useV2 && !situation.amBankerTeam) {
        if (trumpCountInHand >= 12 && beatInfo.isMasterCard && !needKouDiProtect) utility += 8;
        else utility -= 14 + cardSpendCost * 0.65;
      } else {
        if (trumpCountInHand >= 10 && beatInfo.isMasterCard && !needKouDiProtect) utility += 11;
        else utility -= cardSpendCost * 0.65;
      }
      // V3：绝顶主牌对子/三张高效率清主（一轮抽干对手多张主牌）
      // 审计修复②：与 ai-tactics.evaluateLeadTactics 长主清主概念重叠，s90 开启且 legacyLeadBonus=false 时归零（消融）
      if (legacyLeadActive && useV3 && oppsWithTrump > 0 && cards.length >= 2 && beatInfo.isMasterCard && trumpCountInHand >= 8 && !needKouDiProtect) {
        utility += 12;
      }
      // V3：闲家中前盘（手牌 > 10 张）保留大小王控场与止损，避免单张大/小王当普通清主牌消耗
      if (useV3 && hand.length > 10 && cards.length === 1 && effPower >= 9000 && !situation.amBankerTeam) {
        utility -= 22;
      }
    }

    // V2 递刀喂对家毙：对家已断该副牌且仍有主牌时，领出 0 分副牌喂对家毙
    // 审计修复②：与 ai-tactics.evaluateLeadTactics 对家断门助攻概念重叠，s90 开启且 legacyLeadBonus=false 时归零（消融）
    if (legacyLeadActive && useV2 && !effIsMain && cardScore === 0) {
      const partnerPos = getPartnerPos(player.position);
      const partnerVoidSuit = !!(partnerPos && memory.knownVoids[partnerPos] && memory.knownVoids[partnerPos].has(effBucket));
      const partnerVoidMain = !!(partnerPos && memory.knownVoids[partnerPos] && memory.knownVoids[partnerPos].has('__main__'));
      if (partnerVoidSuit && !partnerVoidMain) {
        utility += 8;
      }
    }

    // V3：记牌确认副牌已成绝顶且对手绝无可能毙牌（ruffProb === 0）时，趁早兑现得分/控场
    if (useV3 && isLead && !effIsMain && beatInfo.isMasterCard && beatInfo.ruffProb === 0) {
      utility += cardScore > 0 ? 8 : 4;
    }

    // V3 残局末墩绝顶主牌锁定：仅剩 2 张牌且含 1 张绝顶大主时，先出另一张把大主留到最后一墩保底/抠底
    if (useV3 && isSoleBossTrumpPlay(cards, hand, memory, trumpSuit, currentLevel, 2)) {
      utility -= 24;
    }

    // 残门（该花色场外剩余 <= 10 张）慎领 10 分副牌，防对手断门毙掉送分
    if (!effIsMain && cardScore >= 10) {
      const suitRemain = (memory.unknownByBucket[effBucket] || []).length;
      if (suitRemain <= 10 && beatInfo.ruffProb >= 0.25) {
        utility -= cardScore * (1.2 + beatInfo.ruffProb * 1.8);
      }
    }

    // 避开已知断门的对手花色（除非自己本手已经绝对压制或主牌清主）
    if (beatInfo.knownVoidHits.length > 0 && !effIsMain) {
      utility -= 14 + cardScore * 1.4;
    }
    // P2（消融正收益）：首出「建门」战略加分
    if (useP2 && !effIsMain && cand.kind === 'establish') {
      const eLen = cand.establishLen || suitCounts[cards[0].suit] || 0;
      if (eLen >= 6) utility += W.establishBonus6;
      else if (eLen >= 5) utility += W.establishBonus5;
    }
    if (s90EndgameHeur && hand.length >= 2 && hand.length <= 5) {
      const isBankerSide = Boolean((situation && situation.isBankerTeam) || (stage90 && stage90.mySeat >= 0 && stage90.bankerSeat >= 0 && (stage90.mySeat % 2 === stage90.bankerSeat % 2)));
      const mastersInHand = hand.filter(c => isMainCard(c, trumpSuit, currentLevel) && (beatInfo.isMasterCard || getCardPower(c, trumpSuit, currentLevel) >= 9000));
      if (isLead && isBankerSide && mastersInHand.length === 1 && cards.some(c => c && c.id === mastersInHand[0].id)) {
        utility -= 45;
      } else if (isLead && isBankerSide && effIsMain && mastersInHand.length >= 1 && !cards.some(c => c && c.id === mastersInHand[0].id)) {
        utility += 18;
      } else if (!isBankerSide && effIsMain && cards.length >= 2 && hand.length <= 4) {
        utility -= 35;
      } else if (!isLead && effIsMain && !leadIsMainCurrent && cards.every(c => isMainCard(c, trumpSuit, currentLevel)) && hand.length <= 4 && cardScore < 15 && mastersInHand.length === 1) {
        utility -= 50;
      }
    }
    utility -= cardSpendCost * 0.25;
    if (s90LeadThrow && stage90 && stage90.belief) {
      const s90TrumpRank = gs.trumpRank !== undefined && gs.trumpRank !== null ? gs.trumpRank : currentLevel;
      const s90LeadRaw = aiTactics.evaluateLeadTactics(cards, hand, stage90.belief, {
        trumpSuit,
        trumpRank: s90TrumpRank,
        mySeat: stage90.mySeat,
        bankerSeat: stage90.bankerSeat
      });
      utility += s90LeadRaw * STAGE90_LEAD_TACTICS_WEIGHT;
      const throwGroups = groupIdenticalCards(cards);
      if (throwGroups.length >= 2 && throwGroups.length <= 3 && beatInfo.isMasterCard) {
        utility += aiTactics.evaluateThrowRisk(throwGroups, stage90.belief, {
          trumpSuit,
          trumpRank: s90TrumpRank
        });
      }
    }
    // Stage 97/99 tacticsSmartLead: 零搜索开销领出战术（双门禁防非绝顶主对偏移 + 温和化避敌绝门/助攻对家绝门）
    if (s90SmartLead) {
      const isBankerSide = Boolean(
        (situation && (situation.amBankerTeam || situation.isBankerTeam)) ||
        (stage90 && stage90.mySeat >= 0 && stage90.bankerSeat >= 0 && (stage90.mySeat % 2 === stage90.bankerSeat % 2))
      );
      const unknownMain = (memory.unknownByBucket && memory.unknownByBucket.__main__) || [];
      const remUnknownTrumps = unknownMain.length;
      const isTrumpMulti = effIsMain && cards.length >= 2 && cards.every(c => isMainCard(c, trumpSuit, currentLevel));
      let maxUnknownTrumpPow = -Infinity;
      for (let i = 0; i < unknownMain.length; i++) {
        const p = getCardPower(unknownMain[i], trumpSuit, currentLevel);
        if (p > maxUnknownTrumpPow) maxUnknownTrumpPow = p;
      }
      let myMasterTrumpCount = 0;
      for (let i = 0; i < hand.length; i++) {
        if (isMainCard(hand[i], trumpSuit, currentLevel) && getCardPower(hand[i], trumpSuit, currentLevel) >= maxUnknownTrumpPow) {
          myMasterTrumpCount++;
        }
      }
      const allCardsAreMaster = Boolean(
        beatInfo.isMasterCard &&
        cards.every(c => getCardPower(c, trumpSuit, currentLevel) >= maxUnknownTrumpPow)
      );
      const smartNeedKouDiProtect = hand.length <= 6 || (remUnknownTrumps > 0 && myMasterTrumpCount <= 1);
      if (isBankerSide && trumpCountInHand >= 6 && remUnknownTrumps >= 3 && isTrumpMulti && allCardsAreMaster && !smartNeedKouDiProtect) {
        utility += 8;
      } else if (!effIsMain && beatInfo.knownVoidHits && beatInfo.knownVoidHits.length > 0 && remUnknownTrumps > 0) {
        if (cardScore > 0) utility -= SMART_LEAD_ENEMY_VOID_PENALTY;
        else if (cards.some(c => c && c.value === 'A')) utility -= 10;
      } else if (!effIsMain && trumpCountInHand <= 4) {
        const partnerPosLead = getPartnerPos(player.position);
        const partnerVoidLead = !!(partnerPosLead && memory.knownVoids && memory.knownVoids[partnerPosLead] && memory.knownVoids[partnerPosLead].has(effBucket));
        if (partnerVoidLead && (!beatInfo.knownVoidHits || beatInfo.knownVoidHits.length === 0)) {
          const hasA = cards.some(c => c && c.value === 'A');
          if (!hasA && cardScore <= 5) utility += 8;
        }
      }
    }

    if (s90SafeLead && isLead) {
      utility += aiSafeLead.scoreSafeLead({
        cards,
        player,
        gs,
        memory,
        belief: stage90 ? stage90.belief : null,
        beatInfo,
        trumpSuit,
        currentLevel,
        mySeat: stage90 ? stage90.mySeat : -1,
        trumpCountInHand
      });
    }

    if (beatInfo.isMasterCard) {
      actionLabel = '记牌绝顶抢攻';
      reason = cards.length > 1 ? '场外已无更大同牌型，大牌型稳抢先手' : '记牌确认场外无更大单牌，稳拿本轮控场';
    } else if (cards.length >= 2 && !effIsMain && (VALUE_RANK[cards[0].value] || 0) >= VALUE_RANK.Q) {
      actionLabel = '大牌型控节奏';
      reason = `副牌大${cards.length === 3 ? '三张' : '对子'}先手施压，对手压制概率约 ${Math.round(beatInfo.oppBeatProb * 100)}%`;
    } else {
      actionLabel = '稳健试探领出';
      reason = beatInfo.knownVoidHits.length > 0
        ? '避开对手已知断门，安全消耗小牌'
        : '保留大主与牌型，出安全小牌探路';
    }
  } else {
    // 跟牌场景
    const prevWinner = prevWinnerShared;
    const iBeat = strictBeat;
    const hasWinningPlay = generateMinimaxMoves(hand, roundPlays, trumpSuit, currentLevel)
      .some(play => strictlyBeats(play, prevWinner.play.cards, playCtx));
    let enemyBigRuffActive = false;
    let enemyBigRuffNet = 0;
    if (useStage89Tactics && !leadIsMainCurrent && !prevTeamWinning) {
      const leadEffective = getEffectiveSuit(roundPlays[0].cards[0], playCtx);
      const iAmVoidLead = !hand.some(c => getEffectiveSuit(c, playCtx) === leadEffective);
      const partnerPos = getPartnerPos(player.position);
      const partnerPlayed = roundPlays.some(rp => rp && rp.position === partnerPos);
      const partnerVoid = !!(partnerPos && memory.knownVoids[partnerPos] && memory.knownVoids[partnerPos].has(leadEffective));
      if (iAmVoidLead && !partnerPlayed && partnerVoid && leadEffective !== 'TRUMP') {
        const myTrumpCount = hand.filter(c => isMainCard(c, trumpSuit, currentLevel)).length;
        const handLen = hand.length;
        const trickPoints = memory.tableScore;
        const myTurnIdx = SEAT_TURN_ORDER.indexOf(player.position);
        const nextSeatPos = SEAT_TURN_ORDER[(myTurnIdx + 1) % 4];
        const nextVoid = !!(nextSeatPos && memory.knownVoids[nextSeatPos] && memory.knownVoids[nextSeatPos].has(leadEffective));
        const overruffRisk = nextVoid ? 0.65 : 0.10;
        let trumpSaveCost;
        if (myTrumpCount <= 3 && handLen <= 10) {
          trumpSaveCost = trickPoints >= 15 ? 18 : 45;
        } else if (myTrumpCount >= 5 || (myTrumpCount / Math.max(1, handLen)) >= 0.45) {
          trumpSaveCost = 6;
        } else {
          trumpSaveCost = 18;
        }
        const leadCount = roundPlays[0].cards.length;
        const expectedPartnerPoints = (leadCount >= 2 ? FOLLOW_RUFF_PARTNER_VOID_BONUS + 8 : FOLLOW_RUFF_PARTNER_VOID_BONUS) * (1 - overruffRisk);
        enemyBigRuffActive = true;
        enemyBigRuffNet = trickPoints + expectedPartnerPoints - trumpSaveCost;
      }
    }

    if (iBeat) {
      const winProb = 1 - beatInfo.oppBeatProb;
      // 赢下这墩：拿到桌上分 + 自身分（若我方原本落后，还夺回了桌上分）
      const swingBase = prevTeamWinning ? cardScore : (memory.tableScore * 2 + cardScore);
      expectedScoreGain = winProb * (swingBase * scoreStakes) - (1 - winProb) * (totalTrickScore * 1.3 * scoreStakes);
      const tempoBonus = (prevTeamWinning ? 2 : (isEndgame && needKouDiProtect ? 14 : 9)) +
        (isEndgame && needKouDiProtect && memory.bottomBigJokers > 0 && !prevTeamWinning ? 6 : 0);
      let conserveBonus = ((cand.kind === 'beat_min' || cand.kind === 'beat_clean_min') && memory.tableScore < 10) ? 4.5 : 0;
      let wasteTopPenalty = (cand.kind === 'beat_top' && memory.tableScore === 0) ? 6 : 0;

      // 分支 B：对家已坐大且稳赢时，绝不越位抢压浪费顶张/打乱送分
      if (useStage89Tactics && prevTeamWinning && partnerStable) {
        utility -= 120 + cardSpendCost * 2;
      }
      // 分支 A/主毙：对家断门跑分配合，仅对净收益为正的最小代价主毙加分；否则强抑制
      if (useStage89Tactics && enemyBigRuffActive && !prevTeamWinning && (cand.kind === 'ruff_min' || cand.kind === 'ruff_top')) {
        const powPenalty = ruffCardPowerPenalty(cards, playCtx);
        const net = enemyBigRuffNet - powPenalty;
        if (net > 0) {
          utility += net * 6 - powPenalty * 3;
        } else {
          utility -= 160;
        }
      }

      // V1：干净牌压过奖励，避免用 10/5 压 9/4 后被后位抓分；避免无意义压过已领先的队友
      if (useV1) {
        if (cand.kind === 'beat_clean_min') conserveBonus += 3.5;
        if (cardScore > 0 && !beatInfo.isMasterCard && remainingActors.some(p => !isPartnerPos(player.position, p))) {
          utility -= cardScore * (0.9 + beatInfo.oppBeatProb * 1.4);
        }
        if (prevTeamWinning) {
          const oppsAfter = remainingActors.filter(pos => !isPartnerPos(player.position, pos));
          if (oppsAfter.length === 0) {
            utility -= 45 + cardSpendCost;
          } else {
            const prevBeat = estimateBeatProbability(
              {
                effType: prevWinner.type,
                effIsMain: prevWinner.isMain,
                effPower: prevWinner.power,
                effBucket: prevWinner.isMain ? '__main__' : roundPlays[0].cards[0].suit,
                leadBucket
              },
              remainingActors,
              player.position,
              memory,
              trumpSuit,
              currentLevel
            );
            const prevIsBig = (!prevWinner.isMain && prevWinner.power >= VALUE_RANK.A) ||
              (prevWinner.isMain && prevWinner.power >= 8000);
            if (prevBeat.oppBeatProb <= 0.28 || prevIsBig) {
              utility -= 18;
            }
          }
        }
        if (effIsMain && memory.tableScore <= 5 && hand.length > 8 && effPower >= 5500) {
          utility -= 14;
        }
      }
      if (useV3 && cand.kind === 'beat_top' && effIsMain && memory.tableScore < 10 && effPower >= 9000 && hand.length > 6) {
        utility -= 12;
      }

      // V5-B useTrumpProtect: 跟牌压过分支护唯一绝顶保底主
      // v5-b-late 象限锁：仅 scoreLineDecided / blowoutPossible / 有公开大王底牌 时才触发重度护主惩罚
      const protectQuadrantAllowed = !(lateOnlyMaxHand > 0) || !dynamicTradeoff ||
        dynamicTradeoff.scoreLineDecided || dynamicTradeoff.blowoutPossible || (memory.bottomBigJokers || 0) > 0;
      if (effUseTrumpProtect && dynamicTradeoff && protectQuadrantAllowed && dynamicTradeoff.bottomProtectWeight >= 1.1 && hand.length <= 10) {
        const isSoleBoss = isSoleBossTrumpPlay(cards, player.hand, memory, trumpSuit, currentLevel, 10);
        if (isSoleBoss) {
          const swingValue = swingBase * scoreStakes;
          const bottomProtectPenalty = dynamicTradeoff.bottomProtectWeight * 16;
          if (swingValue < bottomProtectPenalty) {
            utility -= bottomProtectPenalty;
          }
        }
      }

      // 交叉止损局（象限3）：保底无望但 120 分未定 + 残局，仅对出主牌候选激励释放主牌保 120 分
      if (effUseBottomVsScore && dynamicTradeoff && dynamicTradeoff.bottomHopeless && !dynamicTradeoff.scoreLineDecided && isEndgame && effIsMain) {
        utility += 6;
      }

      // 防跑分 + 第二家为对家架桥出大 + 上次同门对家未出分则不大
      const remainingOppsHere = remainingActors.filter(pos => !isPartnerPos(player.position, pos));
      const remainingPartnerHere = remainingActors.find(pos => isPartnerPos(player.position, pos)) || null;
      const lastSeat = remainingActors.length > 0 ? remainingActors[remainingActors.length - 1] : null;
      const lastSeatIsOpp = !!(lastSeat && !isPartnerPos(player.position, lastSeat));
      const isSecondSeat = roundPlays.length === 1;
      const suitScoreTotal = (memory.unknownScoreByBucket && memory.unknownScoreByBucket[leadBucket]) || 0;
      const suitScoreCards = (memory.unknownScoreCountByBucket && memory.unknownScoreCountByBucket[leadBucket]) || 0;
      const offScoreCards = Math.max(0, memory.unknownCards.filter(c => getCardScore(c.value) > 0 && !isMainCard(c, trumpSuit, currentLevel)).length);
      const totalUnknown = Math.max(1, memory.unknownCards.length);
      partnerNoScoreSignal = !!(memory.partnerNoScoreBuckets && memory.partnerNoScoreBuckets.has(leadBucket));

      if (remainingOppsHere.length > 0 && suitScoreCards > 0) {
        if (lastSeatIsOpp) {
          const lastVoidLead = !!(memory.knownVoids[lastSeat] && memory.knownVoids[lastSeat].has(leadBucket));
          const targetCnt = lastVoidLead ? offScoreCards : suitScoreCards;
          lastOppHasScoreProb = hypergeomAtLeastOne(totalUnknown, targetCnt, memory.seatHandCounts[lastSeat] || 0);
        }
        if (isSecondSeat && remainingPartnerHere && !partnerNoScoreSignal) {
          const pVoidLead = !!(memory.knownVoids[remainingPartnerHere] && memory.knownVoids[remainingPartnerHere].has(leadBucket));
          const targetCnt = pVoidLead ? offScoreCards : suitScoreCards;
          partnerHasScoreProb = hypergeomAtLeastOne(totalUnknown, targetCnt, memory.seatHandCounts[remainingPartnerHere] || 0);
        }
      }

      const isRuff = cand.kind === 'ruff_min' || cand.kind === 'ruff_top';
      const antiRunFactor = (effIsMain || isRuff) ? 0 : 1.0;
      const unshieldedScoreRisk = cardScore > 0 && !beatInfo.isMasterCard && remainingOppsHere.length > 0 && beatInfo.oppBeatProb > 0.25;
      let antiRunTriggered = false;
      if (unshieldedScoreRisk) {
        // 无保护高分牌（如 K/10 且场外仍有 A）后位还有对手时，严禁强行出分撞大牌
        utility -= cardScore * (1.4 + beatInfo.oppBeatProb * 2.0);
        conserveBonus = 0;
      } else if (partnerNoScoreSignal && memory.tableScore < 10 && !effIsMain) {
        // 上一次同门对家没出分，不大：强力偏向最小压制省牌
        if (cand.kind === 'beat_min') conserveBonus += 8;
        if (cand.kind === 'beat_top') wasteTopPenalty += 8;
      } else if (!partnerNoScoreSignal && antiRunFactor > 0 && remainingOppsHere.length > 0 && suitScoreTotal > 0 && winProb > 0.35) {
        const antiRunBonus = lastSeatIsOpp
          ? lastOppHasScoreProb * (memory.tableScore > 0 ? 24 : 20) * (winProb - 0.35) * antiRunFactor * scoreStakes
          : 0;
        const partnerBridgeBonus = (isSecondSeat && remainingPartnerHere)
          ? partnerHasScoreProb * 24 * (winProb - 0.35) * antiRunFactor * scoreStakes
          : 0;
        const bonusSum = antiRunBonus + partnerBridgeBonus;
        if ((lastOppHasScoreProb > 0.25 || partnerHasScoreProb > 0.25) && !effIsMain) {
          conserveBonus = 0;
          wasteTopPenalty = 0;
        }
        if (bonusSum > 2.5 && !effIsMain) {
          antiRunTriggered = true;
        }
        utility += bonusSum;
      }

      utility += expectedScoreGain + winProb * tempoBonus + conserveBonus - wasteTopPenalty - cardSpendCost - splitPenalty * 0.7;

      if (cand.kind === 'ruff_min' || cand.kind === 'ruff_top') {
        if (memory.tableScore === 0 && !isEndgame && (cards.length >= 2 || effPower >= 5500)) {
          utility -= W.ruffSavePenalty; // 0 分墩绝不浪费常主 2 / 级牌 / 主牌对子去超毙
        } else if (needKouDiProtect && memory.tableScore === 0 && !isEndgame) {
          utility -= 10; // 保底/抠底关键期不为 0 分小墩浪费主牌
        } else {
          utility += 8;
        }
        actionLabel = '缺门主牌毙牌';
        reason = memory.tableScore > 0
          ? `缺门用最小主牌抢夺桌面 ${memory.tableScore} 分`
          : '副牌缺门以主牌毙牌夺取先手';
      } else if (partnerNoScoreSignal && memory.tableScore < 10 && !effIsMain) {
        actionLabel = '省牌控节奏';
        reason = '上一次同门对家未出分，以最小可赢牌压制节省大牌';
      } else if (antiRunTriggered) {
        actionLabel = '出大防跑分';
        if (isSecondSeat && partnerHasScoreProb > 0.2 && lastOppHasScoreProb > 0.2) {
          reason = '第2家抢大控牌，既接对家送分又防末家跑分';
        } else if (isSecondSeat && partnerHasScoreProb > 0.2) {
          reason = '第2家出大牌架桥，接应后位对家送分';
        } else {
          reason = '后位末家仍可能藏分，出大牌稳控防跑分';
        }
      } else if (prevTeamWinning) {
        actionLabel = '压牌保驾稳赢';
        reason = `队友牌力偏危（后位被压 ${Math.round(beatInfo.oppBeatProb * 100)}%），补压稳住本墩`;
      } else {
        actionLabel = '精准最小压制';
        reason = memory.tableScore > 0
          ? `以最小代价压过对手，抢下本墩 ${totalTrickScore} 分`
          : '以最小可赢牌抢夺先手并保留高牌';
      }
    } else if (prevTeamWinning) {
      // 队友当前领先且我选择不压（顺分 or 垫安全牌）
      const winProb = 1 - beatInfo.oppBeatProb;
      expectedScoreGain = winProb * (cardScore * scoreStakes) - (1 - winProb) * (totalTrickScore * 1.55 * scoreStakes);
      utility += expectedScoreGain - splitPenalty - cardSpendCost * 0.35;

      // 分支 B：对家坐大稳赢，优先送分（不拆对子），无分则按牌力严格升序最小（A 最后绝不送 A）
      if (useStage89Tactics && partnerStable) {
        utility += cardScore * 40;
        if (breaksIntactPair(cards, hand)) utility -= 25;
        if (cardScore === 0) {
          utility -= getPlayPower(cards, trumpSuit, currentLevel) * 3;
          if (cards.some(c => !isMainCard(c, trumpSuit, currentLevel) && c.value === 'A')) {
            utility -= 24;
          }
        }
      }

      // 高风险拒顺分：后位对手压过概率较高时，严格禁止顺出高分牌给对手送分
      if (cardScore > 0 && beatInfo.oppBeatProb > 0.42) {
        utility -= cardScore * (1.2 + beatInfo.oppBeatProb * 2.2);
      } else if (cardScore > 0 && beatInfo.oppBeatProb <= 0.30) {
        utility += cardScore * 0.9 * scoreStakes;
      }

      if (cardScore > 0) {
        const isLastActor = remainingActors.length === 0;
        actionLabel = isLastActor ? '尾家稳健顺分' : (beatInfo.oppBeatProb === 0 ? '稳健顺分' : '低风险顺分');
        reason = isLastActor
          ? `后位无对手，安全顺出 ${cardScore} 分`
          : (beatInfo.oppBeatProb === 0
            ? `场外已无更大牌，安全顺出 ${cardScore} 分`
            : `队友大概率稳赢（被压仅 ${Math.round(beatInfo.oppBeatProb * 100)}%），顺出 ${cardScore} 分`);
      } else {
        actionLabel = '保驾垫安全牌';
        reason = beatInfo.oppBeatProb > 0.42
          ? `后位对手有 ${Math.round(beatInfo.oppBeatProb * 100)}% 概率反压，避免送分`
          : '无分可顺，出安全小牌保留大主与牌型';
      }
    } else {
      // 对手领先且压不过：绝不送分、保护牌型与主牌（V1 兼顾清短门造断门）
      expectedScoreGain = -(cardScore * 1.8 * scoreStakes);
      utility += expectedScoreGain - splitPenalty - cardSpendCost * 0.8;
      // 分支 C：敌方坐大且我方无法严格压制时按代价严格排序（分值×100 >> 拆对18 >> 牌力），杜绝以 A 跟 A
      if (useStage89Tactics && !hasWinningPlay) {
        const hasLooseAce = cards.some(c => c.value === 'A' && !isMainCard(c, trumpSuit, currentLevel));
        if (hasLooseAce) utility -= calcFollowLoseCost(cards, hand, playCtx) * 2;
      }
      if (useV1 && cardScore === 0 && trumpCountInHand >= 6 && (cand.kind === 'pad_small' || cand.kind === 'dump_small')) {
        const dumpedNonMain = cards.filter(c => !isMainCard(c, trumpSuit, currentLevel));
        for (const dc of dumpedNonMain) {
          const sLen = suitCounts[dc.suit] || 99;
          if (sLen === 1) utility += 8;
          else if (sLen <= 2) utility += 4.5;
        }
      }
      if (useV3 && isSoleBossTrumpPlay(cards, hand, memory, trumpSuit, currentLevel, 6) && cards.length < hand.length) {
        utility -= 22;
      }
      actionLabel = '压不过避分止损';
      reason = '本墩暂不占优，出最小非分杂牌止损并保护牌型';
    }
  }

  // P1：残局绝顶控场张数保留奖励
  if (useP1 && isEndgame && cards.length < hand.length) {
    const remHand = removeCardsFromHand(hand, cards);
    const remGuaranteed = countGuaranteedTricks(remHand, memory, trumpSuit, currentLevel);
    if (remGuaranteed > 0) {
      utility += remGuaranteed * 4;
    }
  }

  // Task 3：残局 3~6 手保底/抠底多步规划（只在 hand.length<=6 启用，复用现有预算）
  if (endgamePlan && endgamePlan.active) {
    const tracker = endgamePlan.tracker;
    const bottomWeight = endgamePlan.endgameBottomWeight * (s90Threshold ? stage90BottomFactor : 1);
    const isLastPlay = cards.length >= hand.length;
    const isMainCardFn = (c) => isMainCard(c, trumpSuit, currentLevel);
    const containsMasterTrump = cards.some(c => isMainCardFn(c) && tracker.isMasterCard(c, playCtx));
    const containsMasterAny = cards.some(c => tracker.isMasterCard(c, playCtx));
    const mastersInHand = hand.filter(c => isMainCardFn(c) && tracker.isMasterCard(c, playCtx));
    if (endgamePlan.isBankerSide) {
      // 规则1：锁死唯一顶张主（或唯一顶张主对），非最后一手且桌面分<15 时提前交出重罚
      if (mastersInHand.length >= 1 && mastersInHand.length <= 2) {
        const masterGroups = groupIdenticalCards(mastersInHand);
        if (masterGroups.length === 1 && containsMasterTrump && !isLastPlay && memory.tableScore < 15) {
          utility -= bottomWeight * 0.8;
        }
      }
      // 规则2：我方领出 3~5 手，优先次大主清主逼大
      if (isLead && hand.length >= 3 && hand.length <= 5) {
        const myTrumps = hand.filter(isMainCardFn);
        if (myTrumps.length >= 2 && tracker.remainingEnemyTrumpEstimate(playCtx) > 0) {
          const nonMasterTrumps = myTrumps.filter(c => !tracker.isMasterCard(c, playCtx));
          if (nonMasterTrumps.length > 0 && cards.every(isMainCardFn)) {
            const maxNonMasterPow = Math.max(...nonMasterTrumps.map(c => getCardPower(c, trumpSuit, currentLevel)));
            if (!containsMasterTrump) {
              utility += 10 + (getPlayPower(cards, trumpSuit, currentLevel) === maxNonMasterPow ? 6 : 0);
            } else {
              utility -= 6;
            }
          }
        }
      }
      // 规则3：跟牌/垫牌无法赢墩时，优先垫非绝顶小副牌，保留顶张主/顶张副
      if (!isLead && !strictBeat && !isLastPlay && hand.length >= 2 && hand.length <= 5) {
        if (containsMasterAny) utility -= bottomWeight * 0.5;
        if (cards.every(c => !isMainCardFn(c) && !tracker.isMasterCard(c, playCtx))) utility += 6;
      }
    } else {
      const hasTrump = hand.some(isMainCardFn);
      const hasMasterCard = hand.some(c => tracker.isMasterCard(c, playCtx));
      const canKoudi = hasTrump || hasMasterCard;
      if (!canKoudi) {
        // 规则2：无力抠底时将底牌权重衰减为 0，全力抢桌面分
        if (strictBeat && memory.tableScore > 0) utility += memory.tableScore * 2;
      } else {
        // 规则1：保留主对/拖拉机或绝顶大主至最后一手抠底
        if (!isLastPlay && containsMasterTrump) utility -= bottomWeight * 0.5;
        const mainGroups = groupIdenticalCards(hand.filter(isMainCardFn));
        for (const grp of mainGroups) {
          if (!grp || grp.length < 2) continue;
          const key = `${grp[0].suit}|${grp[0].value}`;
          const playedCount = cards.filter(c => `${c.suit}|${c.value}` === key).length;
          if (playedCount > 0 && playedCount < grp.length) {
            utility -= bottomWeight * 0.35;
          }
        }
      }
    }
  }

  if (s90FollowRuff) utility += stage90SplitAdjust;

  return {
    cand,
    utility,
    beatInfo,
    teamWinProb,
    cardScore,
    totalTrickScore,
    expectedScoreGain,
    actionLabel,
    reason,
    partnerNoScoreSignal,
    lastOppHasScoreProb,
    partnerHasScoreProb
  };
}

/**
 * 确定性种子 PRNG（保证相同公开状态可复现）
 */

module.exports = {
  evaluateCandidateAnalytically,
  generateCandidates
};
