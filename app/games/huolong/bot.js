/**
 * 攉龙机器人/托管自动出牌、扣底策略与智能出牌提示
 */
const {
  isMainCard,
  getCardScore,
  getCardPower,
  getSuitForNthJoker
} = require('./rules');
const { computeVipHint } = require('./hint-ai');
const aiTactics = require('./ai-tactics');
const aiWorkerPool = require('./ai-worker-pool');
const { DEFAULT_AI_FLAGS } = require('./ai/card-utils');
const deepBottomMod = require('./ai/deep-bottom-master');
const { validateLead } = require('./rules');

function getAutoBuryCards(player, gs) {
  const aiFlags = gs && gs.aiFlags ? gs.aiFlags : null;
  const deepBottomOn = !!(aiFlags && aiFlags.deepBottomMaster !== undefined
    ? aiFlags.deepBottomMaster
    : (gs && gs.deepBottomMaster !== undefined ? gs.deepBottomMaster : DEFAULT_AI_FLAGS.deepBottomMaster));
  const finishBury = (baselineIds) => {
    if (!deepBottomOn || !gs || !player || !Array.isArray(player.hand) || player.hand.length !== 45) return baselineIds;
    const byId = new Map();
    for (const c of player.hand) if (c && c.id && !byId.has(c.id)) byId.set(c.id, c);
    const baselineCards = Array.isArray(baselineIds) ? baselineIds.map(id => byId.get(id)).filter(Boolean) : null;
    try {
      const opt = {
        trumpSuit: gs.trumpSuit,
        trumpRank: gs.trumpRank !== undefined && gs.trumpRank !== null ? gs.trumpRank : gs.currentLevel,
        bottomCount: 6,
        baselineCards: baselineCards && baselineCards.length === 6 ? baselineCards : undefined
      };
      if (gs.deepBottomMaxThinkMs !== undefined && gs.deepBottomMaxThinkMs !== null && Number.isFinite(Number(gs.deepBottomMaxThinkMs))) {
        opt.maxThinkMs = Number(gs.deepBottomMaxThinkMs);
      }
      const res = deepBottomMod.chooseDeepBottom(player.hand, opt);
      if (res && Array.isArray(res.cardIds) && res.cardIds.length === 6 && new Set(res.cardIds).size === 6 && res.cardIds.every(id => byId.has(id))) {
        return res.cardIds;
      }
    } catch (_e) {
      // 回退基线埋底结果
    }
    return baselineIds;
  };
  const tacticsOn = aiFlags && aiFlags.tacticsBottom !== undefined
    ? !!aiFlags.tacticsBottom
    : (aiFlags && aiFlags.tactics !== undefined
      ? !!aiFlags.tactics
      : !(gs && gs.enableTactics === false));
  const bottomOptOn = (() => {
    const hasAi = aiFlags && (aiFlags.tacticsBottomOptimizer !== undefined || aiFlags.tacticsBottomCombo !== undefined);
    if (hasAi) return !!(aiFlags.tacticsBottomOptimizer || aiFlags.tacticsBottomCombo);
    const hasGs = gs && (gs.tacticsBottomOptimizer !== undefined || gs.tacticsBottomCombo !== undefined);
    if (hasGs) return !!(gs.tacticsBottomOptimizer || gs.tacticsBottomCombo);
    return !!DEFAULT_AI_FLAGS.tacticsBottomOptimizer;
  })();
  const bottomSafeGuardOn = (() => {
    if (aiFlags && aiFlags.tacticsBottomSafeGuard !== undefined) return !!aiFlags.tacticsBottomSafeGuard;
    if (gs && gs.tacticsBottomSafeGuard !== undefined) return !!gs.tacticsBottomSafeGuard;
    return !!DEFAULT_AI_FLAGS.tacticsBottomSafeGuard;
  })();
  if (gs && tacticsOn && player && Array.isArray(player.hand) && player.hand.length > 6) {
    try {
      const res = aiTactics.chooseOptimalBottom(player.hand, {
        trumpSuit: gs.trumpSuit,
        trumpRank: gs.trumpRank !== undefined && gs.trumpRank !== null ? gs.trumpRank : gs.currentLevel,
        bottomCount: 6,
        tacticsBottomOptimizer: bottomOptOn,
        tacticsBottomSafeGuard: bottomSafeGuardOn,
        fastBottomSearch: !!(aiFlags && aiFlags.fastBottomSearch !== undefined ? aiFlags.fastBottomSearch : (gs && gs.fastBottomSearch !== undefined ? gs.fastBottomSearch : DEFAULT_AI_FLAGS.fastBottomSearch)),
        disableBottomSearch: !!(gs && gs.disableBottomSearch)
      });
      if (res && Array.isArray(res.cards) && res.cards.length === 6) {
        const ids = res.cards.map(c => c && c.id).filter(Boolean);
        if (ids.length === 6 && new Set(ids).size === 6) return finishBury(ids);
      }
    } catch (_e) {
      // 回退既有埋底逻辑
    }
  }
  const { trumpSuit, currentLevel } = gs;
  const seen = new Set();
  const unique = [];
  for (const card of (player.hand || [])) {
    if (!card || !card.id || seen.has(card.id)) continue;
    seen.add(card.id);
    unique.push(card);
  }
  if (unique.length <= 6) return unique.map(c => c.id);

  // 统计各副牌花色分布与同张数（用于整门清光造断门 + 不拆对子/三张）
  const offSuitGroups = { spade: [], heart: [], diamond: [], club: [] };
  const identicalCounts = new Map();
  for (const c of unique) {
    const key = `${c.suit}|${c.value}`;
    identicalCounts.set(key, (identicalCounts.get(key) || 0) + 1);
    if (!isMainCard(c, trumpSuit, currentLevel) && offSuitGroups[c.suit]) {
      offSuitGroups[c.suit].push(c);
    }
  }

  const pickedIds = [];
  const pickedSet = new Set();

  // 1. 优先整门清光无分短副牌（造绝门以便第1墩即主牌毙牌）
  const shortCleanSuits = Object.entries(offSuitGroups)
    .filter(([, list]) => list.length > 0 && list.length <= 6 && list.every(c => getCardScore(c.value) === 0 && c.value !== 'A'))
    .sort((a, b) => a[1].length - b[1].length);
  for (const [, list] of shortCleanSuits) {
    if (pickedIds.length + list.length <= 6) {
      for (const c of list) {
        if (!pickedSet.has(c.id)) {
          pickedSet.add(c.id);
          pickedIds.push(c.id);
        }
      }
    }
  }

  // 2. 强主兜底策略：主牌极厚（>=15 张且 >=4 张王/级牌）时，允许顺手埋掉短门散 5/10（绝不埋 K/A）
  if (pickedIds.length < 6) {
    const trumpCount = unique.filter(c => isMainCard(c, trumpSuit, currentLevel)).length;
    const topTrumpCount = unique.filter(c => c.jokerType || c.value === currentLevel).length;
    if (trumpCount >= 15 && topTrumpCount >= 4) {
      const loosePointSuits = Object.entries(offSuitGroups)
        .filter(([, list]) => list.length > 0 && list.length <= 2 && list.every(c => c.value === '5' || c.value === '10' || getCardScore(c.value) === 0))
        .sort((a, b) => a[1].length - b[1].length);
      for (const [, list] of loosePointSuits) {
        const avail = list.filter(c => !pickedSet.has(c.id));
        if (avail.length > 0 && pickedIds.length + avail.length <= 6) {
          for (const c of avail) {
            pickedSet.add(c.id);
            pickedIds.push(c.id);
          }
        }
      }
    }
  }

  // 3. 剩余槽位：非主非分优先 -> 孤张优先(不拆对/三) -> 保留 A -> 按牌力从小到大
  if (pickedIds.length < 6) {
    const rest = unique.filter(c => !pickedSet.has(c.id));
    rest.sort((a, b) => {
      const aMain = isMainCard(a, trumpSuit, currentLevel);
      const bMain = isMainCard(b, trumpSuit, currentLevel);
      if (aMain !== bMain) return aMain ? 1 : -1;
      const aScore = getCardScore(a.value), bScore = getCardScore(b.value);
      if (aScore !== bScore) return aScore - bScore;
      const aCnt = identicalCounts.get(`${a.suit}|${a.value}`) || 1;
      const bCnt = identicalCounts.get(`${b.suit}|${b.value}`) || 1;
      if (aCnt !== bCnt) return aCnt - bCnt;
      const aAce = a.value === 'A' ? 1 : 0;
      const bAce = b.value === 'A' ? 1 : 0;
      if (aAce !== bAce) return aAce - bAce;
      return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
    });
    for (const c of rest) {
      if (pickedIds.length >= 6) break;
      pickedIds.push(c.id);
    }
  }

  return finishBury(pickedIds.slice(0, 6));
}

function getAutoPlayCards(player, gs) {
  const { trumpSuit, currentLevel, roundPlays } = gs;
  const hand = player.hand;
  if (hand.length === 0) return [];

  if (roundPlays.length === 0) {
    // 首家出牌：出最小的非分牌单张
    const sorted = [...hand].sort((a, b) => getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel));
    const nonScore = sorted.find(c => getCardScore(c.value) === 0);
    return [nonScore ? nonScore.id : sorted[0].id];
  }

  // 跟牌
  const leadCards = roundPlays[0].cards;
  const needCount = leadCards.length;
  const leadCard = leadCards[0];
  const leadIsMain = isMainCard(leadCard, trumpSuit, currentLevel);
  const leadSuit = leadIsMain ? '__main__' : leadCard.suit;

  // 找同花色/同类型的牌
  const matchCards = hand.filter(c => {
    const cIsMain = isMainCard(c, trumpSuit, currentLevel);
    return leadIsMain ? cIsMain : (!cIsMain && c.suit === leadSuit);
  });

  let selected = [];
  if (matchCards.length >= needCount) {
    // 有足够同花色牌：出最小的
    const sorted = [...matchCards].sort((a, b) => getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel));
    // 优先出非分牌
    const nonScore = sorted.filter(c => getCardScore(c.value) === 0);
    const pool = nonScore.length >= needCount ? nonScore : sorted;
    selected = pool.slice(0, needCount);
  } else {
    // 同花色不够，先出完同花色，剩下出最小的其他牌
    selected = [...matchCards];
    const remaining = hand.filter(c => !matchCards.includes(c))
      .sort((a, b) => getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel));
    // 优先出非分牌
    const nonScoreRemaining = remaining.filter(c => getCardScore(c.value) === 0);
    const pool = nonScoreRemaining.length >= (needCount - selected.length) ? nonScoreRemaining : remaining;
    while (selected.length < needCount && pool.length > 0) {
      selected.push(pool.shift());
    }
    while (selected.length < needCount && remaining.length > 0) {
      selected.push(remaining.shift());
    }
  }

  return selected.map(c => c.id);
}

/**
 * 智能出牌提示：仅基于当前玩家手牌与公开牌面计算，严禁读取其他玩家手牌。
 * @param {object} player 当前玩家对象（使用 player.hand、player.position）
 * @param {object} gs 当前对局状态（含 roundPlays、playedHistory、trumpSuit、currentLevel 等公开信息）
 * @param {object} [options] { isVip?: boolean }
 * @returns {{ cardIds: string[], strategy: 'vip' | 'basic', analysis: object | null }}
 */
function getHintCards(player, gs, options = {}) {
  const isVip = !!(options && options.isVip);
  const strategy = isVip ? 'vip' : 'basic';
  const hand = (player && Array.isArray(player.hand)) ? player.hand : [];
  if (hand.length === 0 || !gs) {
    return { cardIds: [], strategy, analysis: null };
  }

  const roundPlays = Array.isArray(gs.roundPlays) ? gs.roundPlays : [];
  let rawIds;
  let analysis = null;
  if (!isVip) {
    rawIds = getAutoPlayCards(player, {
      trumpSuit: gs.trumpSuit,
      currentLevel: gs.currentLevel,
      roundPlays
    });
  } else {
    const vipOptions = { ...(options || {}) };
    if (vipOptions.aiFlags === undefined && gs.aiFlags !== undefined) vipOptions.aiFlags = gs.aiFlags;
    if (vipOptions._telemetry === undefined && gs._telemetry !== undefined) vipOptions._telemetry = gs._telemetry;
    const dsFlag = vipOptions.aiFlags && vipOptions.aiFlags.deepSearchEngine !== undefined
      ? vipOptions.aiFlags.deepSearchEngine
      : (gs.aiFlags && gs.aiFlags.deepSearchEngine !== undefined
        ? gs.aiFlags.deepSearchEngine
        : (vipOptions.deepSearchEngine !== undefined ? vipOptions.deepSearchEngine : gs.deepSearchEngine));
    const dsV2Flag = vipOptions.aiFlags && vipOptions.aiFlags.deepSearchV2 !== undefined
      ? vipOptions.aiFlags.deepSearchV2
      : (gs.aiFlags && gs.aiFlags.deepSearchV2 !== undefined
        ? gs.aiFlags.deepSearchV2
        : (vipOptions.deepSearchV2 !== undefined ? vipOptions.deepSearchV2 : gs.deepSearchV2));
    const sv3Flag = vipOptions.aiFlags && vipOptions.aiFlags.smartSimV3 !== undefined
      ? vipOptions.aiFlags.smartSimV3
      : (gs.aiFlags && gs.aiFlags.smartSimV3 !== undefined
        ? gs.aiFlags.smartSimV3
        : (vipOptions.smartSimV3 !== undefined ? vipOptions.smartSimV3 : gs.smartSimV3));
    if (dsFlag && !(vipOptions.maxThinkMs !== undefined && vipOptions.maxThinkMs !== null && Number.isFinite(Number(vipOptions.maxThinkMs)))) {
      vipOptions.maxThinkMs = (sv3Flag || dsV2Flag) ? 80 : 40;
    }
    const vipRes = computeVipHint(player, gs, vipOptions);
    rawIds = vipRes.cardIds;
    analysis = vipRes.analysis || null;
  }

  // 防御性校验：去重并确保所有 cardId 均在当前手牌中
  const handIdSet = new Set(hand.map(c => c.id));
  const seen = new Set();
  const cardIds = [];
  for (const id of rawIds) {
    if (handIdSet.has(id) && !seen.has(id)) {
      seen.add(id);
      cardIds.push(id);
    }
  }
  // Stage 109 兜底：空墩领出必须通过 validateLead（single/pair/triple），异常时回退首张合法单牌
  if (roundPlays.length === 0) {
    const selectedCards = cardIds.map(id => hand.find(c => c.id === id)).filter(Boolean);
    if (selectedCards.length === 0 || !validateLead(selectedCards).ok) {
      return { cardIds: [hand[0].id], strategy, analysis };
    }
  }

  return { cardIds, strategy, analysis };
}

/**
 * Stage 91 Task 4/5：把 index.js 的叫主/反主状态适配为 ai-tactics.evaluateBidOrCounter 输入（纯评估，不改状态）。
 * 源码口径（index.js handleDeclareJoker / tryBotAutoDeclareJoker）：
 * - 首叫：无 gs.declarer；自己入参（不区分自己/对家反亮——index.js 调用前已拦截同队/同 declarer，故此处按敌方处理）。
 * - 反主：gs.declarer 存在时只可能是敌方反亮（需 2 张大王），currentBid.suit / jokerCount 取 declarer 记录。
 */
function evaluateBidOrCounterForBot(player, gs) {
  const hand = (player && Array.isArray(player.hand)) ? player.hand : [];
  if (!gs || hand.length === 0) return null;
  const posOrder = ['top', 'left', 'bottom', 'right'];
  const mySeat = posOrder.indexOf(player && player.position);
  const currentBid = gs.declarer && typeof gs.declarer === 'object'
    ? {
        seat: (mySeat + 1) % 4, // index.js 已保证 declarer 为敌方（同队/本人不会进入调用）
        suit: gs.declarer.suit || null,
        jokerCount: Number(gs.declarer.jokerCount) || 1
      }
    : null;
  return aiTactics.evaluateBidOrCounter(hand, {
    currentBid,
    trumpRank: gs.currentLevel,
    mySeat,
    bankerSeat: -1,
    isDealerRound: true,
    enableBid: gs.aiFlags && gs.aiFlags.bid !== undefined
      ? !!gs.aiFlags.bid
      : (gs.enableBid !== undefined ? !!gs.enableBid : true)
  });
}

/**
 * 机器人/托管亮主决策（首局抢亮阶段，结合实际定主花色长度评估）
 * Stage 91：gs.enableBid===true 时改用 ai-tactics.evaluateBidOrCounter 叫反主评估（默认不启用，保持旧行为）
 */
function shouldBotDeclareJoker(player, gs) {
  const hand = (player && Array.isArray(player.hand)) ? player.hand : [];
  if (hand.length === 0 || !gs) return false;
  const bidEnabled = gs.aiFlags && gs.aiFlags.bid !== undefined
    ? !!gs.aiFlags.bid
    : gs.enableBid === true;
  if (bidEnabled) {
    try {
      const decision = evaluateBidOrCounterForBot(player, gs);
      if (decision) {
        return decision.action === 'bid' || decision.action === 'strengthen' || decision.action === 'counter';
      }
    } catch (_e) {
      // 评估异常回退旧逻辑
    }
  }
  const bigIndexes = [];
  for (let i = 0; i < hand.length; i++) {
    if (hand[i] && hand[i].jokerType === 'big') bigIndexes.push(i);
  }
  const bigJokerCount = bigIndexes.length;
  if (bigJokerCount < 1) return false;

  const hasDeclarer = Boolean(gs.declarer && typeof gs.declarer.playerIdx === 'number');
  const declareWithCount = hasDeclarer ? 2 : 1;
  if (hasDeclarer && bigJokerCount < 2) return false;

  const levelCount = hand.filter(c => c.value === gs.currentLevel).length;
  const smallJokerCount = hand.filter(c => c.jokerType === 'small').length;
  const suitCounts = { spade: 0, heart: 0, diamond: 0, club: 0 };
  for (const c of hand) {
    if (!c.jokerType && suitCounts[c.suit] !== undefined) suitCounts[c.suit]++;
  }
  const maxSuitCount = Math.max(0, ...Object.values(suitCounts));

  // 检查第 declareWithCount 张大王之后是否已有非王牌，从而确定实际会亮出的花色
  const nthBigIdx = bigIndexes[Math.min(declareWithCount - 1, bigIndexes.length - 1)];
  let hasNonJokerAfter = false;
  for (let i = nthBigIdx + 1; i < hand.length; i++) {
    if (hand[i] && !hand[i].isJoker) {
      hasNonJokerAfter = true;
      break;
    }
  }
  const targetSuit = hasNonJokerAfter ? getSuitForNthJoker(player, declareWithCount) : null;
  const targetSuitCount = targetSuit ? (suitCounts[targetSuit] || 0) : null;

  if (hasDeclarer) {
    // 反亮他人时：若花色已确定，严禁反亮到短门（需 >=4 张或 >=3 张配极强王/级牌）
    if (targetSuitCount !== null) {
      return targetSuitCount >= 4 || (targetSuitCount >= 3 && smallJokerCount + levelCount >= 3);
    }
    return smallJokerCount + levelCount >= 2 || maxSuitCount >= 5;
  }

  const dealRound = Number(gs.dealRound || 0);
  if (targetSuitCount !== null && targetSuitCount <= 1 && dealRound < 25 && bigJokerCount === 1) {
    return false;
  }
  if (bigJokerCount >= 2) return true;
  if (dealRound >= 20) return true;
  return levelCount >= 2 || maxSuitCount >= 5;
}

/**
 * 机器人/托管扣王索牌数量决策（区分庄闲身份、大王数与主牌厚度）
 */
function getAutoJokerClaimCount(player, gs, ctx = {}) {
  const hand = (player && Array.isArray(player.hand)) ? player.hand : [];
  if (hand.length === 0 || !gs) return 0;
  const bigJokerCount = hand.filter(c => c.jokerType === 'big').length;
  if (bigJokerCount <= 1) return 0;

  const amBankerTeam = Boolean(ctx && ctx.amBankerTeam);
  const trumpCount = hand.filter(c => isMainCard(c, gs.trumpSuit, gs.currentLevel)).length;
  const smallJokerCount = hand.filter(c => c.jokerType === 'small').length;
  const levelCount = hand.filter(c => c.value === gs.currentLevel).length;

  if (bigJokerCount === 2) {
    if (amBankerTeam) {
      return (trumpCount >= 12 || (trumpCount >= 10 && smallJokerCount + levelCount >= 3)) ? 1 : 0;
    }
    return (trumpCount >= 14 || (trumpCount >= 12 && smallJokerCount + levelCount >= 3)) ? 1 : 0;
  }

  // bigJokerCount >= 3
  if (amBankerTeam && trumpCount >= 16 && smallJokerCount >= 2) return 3;
  if (amBankerTeam ? trumpCount >= 11 : trumpCount >= 13) return 2;
  return trumpCount >= 9 ? 1 : 0;
}

// ===================== Stage 93：线程池异步调用 + 防串台 + 主线程兜底 =====================

function resolveMetaSeat(meta, player) {
  if (meta && meta.expectedSeat !== undefined && meta.expectedSeat !== null) return Number(meta.expectedSeat);
  if (meta && meta.playerIdx !== undefined && meta.playerIdx !== null) return Number(meta.playerIdx);
  if (player && player.seat !== undefined && player.seat !== null) return Number(player.seat);
  if (player && player.position) {
    const order = ['top', 'left', 'bottom', 'right'];
    const idx = order.indexOf(player.position);
    if (idx >= 0) return idx;
  }
  return null;
}

function captureExpected(meta, player, _gs) {
  const m = meta || {};
  const room = m.room || null;
  const expectedGameId = m.expectedGameId !== undefined ? m.expectedGameId : (room ? room.gameId : undefined);
  const expectedTurnSeq = m.expectedTurnSeq !== undefined ? m.expectedTurnSeq : (room ? room.turnSeq : undefined);
  const expectedSeat = resolveMetaSeat(m, player);
  if (m.expectedGameId === undefined && m.expectedTurnSeq === undefined && m.expectedSeat === undefined && expectedGameId === undefined && expectedTurnSeq === undefined && expectedSeat === null) {
    return null;
  }
  return { expectedGameId, expectedTurnSeq, expectedSeat, room, playerIdx: m.playerIdx, roomId: m.roomId };
}

function isResultStale(expected, meta) {
  if (!expected) return false;
  const m = meta || {};
  if (typeof m.isCurrent === 'function') {
    try {
      if (!m.isCurrent()) return true;
    } catch (_e) {
      return true;
    }
  }
  const room = expected.room || m.room;
  if (!room) return false;
  if (expected.expectedGameId !== undefined && room.gameId !== undefined && room.gameId !== expected.expectedGameId) return true;
  if (expected.expectedTurnSeq !== undefined && room.turnSeq !== undefined && room.turnSeq !== expected.expectedTurnSeq) return true;
  const gs = room.gameState;
  if (gs && gs.phase !== undefined && gs.phase !== 'playing') return true;
  if (expected.expectedSeat !== null && expected.expectedSeat !== undefined && gs) {
    if (gs.currentTurn !== undefined && gs.currentTurn !== null && Number(gs.currentTurn) !== Number(expected.expectedSeat)) return true;
  }
  const players = room.players;
  if (Array.isArray(players) && expected.expectedSeat !== null && expected.expectedSeat !== undefined) {
    if (expected.expectedSeat < 0 || expected.expectedSeat >= players.length) return true;
  }
  return false;
}

function stripNonSerializableOptions(options) {
  const src = options && typeof options === 'object' ? options : {};
  const out = {};
  for (const key of Object.keys(src)) {
    if (key === 'meta' || key === 'room' || key === 'ws' || key === 'isCurrent' || key === 'buildHintGs' || key === 'hintGs') continue;
    out[key] = src[key];
  }
  return out;
}

function buildPureHeuristicFlags(gs, options) {
  const base = (options && options.aiFlags) || (gs && gs.aiFlags) || {};
  const pick = (key) => base[key] !== undefined ? !!base[key] : DEFAULT_AI_FLAGS[key];
  return {
    nnAdvisor: false,
    nnAdvisorV2: false,
    nnAdvisorV3: false,
    deepNnAdvisor: false,
    deepSearchEngine: false,
    deepSearchLeafValue: false,
    deepBottomMaster: false,
    deepSearchV2: false,
    smartSimV3: false,
    deepPriorS129: false,
    tactics: pick('tactics'),
    tacticsBottom: pick('tacticsBottom'),
    tacticsBottomOptimizer: (base.tacticsBottomOptimizer !== undefined || base.tacticsBottomCombo !== undefined)
      ? !!(base.tacticsBottomOptimizer || base.tacticsBottomCombo)
      : DEFAULT_AI_FLAGS.tacticsBottomOptimizer,
    tacticsBottomSafeGuard: pick('tacticsBottomSafeGuard'),
    tacticsMultiFollowFix: pick('tacticsMultiFollowFix'),
    tacticsBid: pick('tacticsBid'),
    tacticsLeadThrow: pick('tacticsLeadThrow'),
    tacticsSmartLead: pick('tacticsSmartLead'),
    tacticsSafeLead: pick('tacticsSafeLead'),
    tacticsFollowRuff: pick('tacticsFollowRuff'),
    tacticsTempoGuard: false,
    tacticsThreshold: pick('tacticsThreshold'),
    tacticsEndgameHeur: pick('tacticsEndgameHeur'),
    bid: pick('bid'),
    bayesian: pick('bayesian'),
    equivTt: pick('equivTt'),
    endgamePimc: false,
    fastEndgameSolver: false,
    fastRolloutEngine: false,
    fastRolloutLeafValue: false,
    fastBottomSearch: false,
    midEndgameSearch: false,
    midPimc: false,
    pointDefense: pick('pointDefense')
  };
}

function syncFallbackHint(player, gs, options, reason) {
  const opts = stripNonSerializableOptions(options);
  opts.aiFlags = buildPureHeuristicFlags(gs, options);
  opts.eventLoopLagMs = 0;
  try {
    const res = getHintCards(player, gs, opts);
    return { ...res, fallback: true, fallbackReason: reason || 'degraded' };
  } catch (_e) {
    try {
      const ids = getAutoPlayCards(player, gs);
      return { cardIds: Array.isArray(ids) ? ids : [], strategy: 'basic', analysis: null, fallback: true, fallbackReason: 'fallback_error' };
    } catch (_e2) {
      return { cardIds: [], strategy: 'basic', analysis: null, fallback: true, fallbackReason: 'fallback_error' };
    }
  }
}

/**
 * 异步出牌决策（线程池）：options 为原 getHintCards options；meta 可传
 * { room, roomId, playerIdx, expectedGameId, expectedTurnSeq, expectedSeat, isCurrent } 用于回包防串台校验。
 * 返回与原 getHintCards 同构；降级/兜底时附 fallback:true；回包过期时返回 empty + stale:true 由调用方丢弃。
 */
async function getHintCardsAsync(player, gs, options = {}, meta = {}) {
  const expected = captureExpected(meta, player, gs);
  const workerOptions = stripNonSerializableOptions(options);
  workerOptions.eventLoopLagMs = 0;
  const payload = {
    player: { position: player && player.position, seat: player && player.seat, hand: player && player.hand },
    gs: { ...(gs || {}), eventLoopLagMs: 0 },
    options: workerOptions
  };
  let result;
  try {
    result = await aiWorkerPool.requestAiDecision({ type: 'play', payload }, {
      timeoutMs: Number.isFinite(Number(options && options.timeoutMs)) ? Number(options.timeoutMs) : 1500,
      poolSize: options && options.poolSize
    });
  } catch (err) {
    return syncFallbackHint(player, gs, options, err && err.message ? err.message : String(err));
  }
  if (!result || result.degraded) {
    return syncFallbackHint(player, gs, options, result && result.reason ? result.reason : 'degraded');
  }
  if (isResultStale(expected, meta)) {
    return { cardIds: [], strategy: 'vip', analysis: null, stale: true, discarded: true };
  }
  return result;
}

async function getAutoBuryCardsAsync(player, gs, meta = {}) {
  const expected = captureExpected(meta, player, gs);
  let result;
  try {
    result = await aiWorkerPool.requestAiDecision({ type: 'bottom', payload: { player, gs: gs || {} } }, {
      timeoutMs: Number(meta && meta.timeoutMs) > 0 ? Number(meta.timeoutMs) : 1500,
      poolSize: meta && meta.poolSize
    });
  } catch (_err) {
    return getAutoBuryCards(player, gs);
  }
  if (!result || result.degraded) return getAutoBuryCards(player, gs);
  if (isResultStale(expected, meta)) return [];
  return result;
}

async function evaluateBidOrCounterForBotAsync(player, gs, meta = {}) {
  const expected = captureExpected(meta, player, gs);
  let result;
  try {
    result = await aiWorkerPool.requestAiDecision({ type: 'bid', payload: { player, gs: gs || {}, mode: meta && meta.mode } }, {
      timeoutMs: Number(meta && meta.timeoutMs) > 0 ? Number(meta.timeoutMs) : 1500,
      poolSize: meta && meta.poolSize
    });
  } catch (_err) {
    return evaluateBidOrCounterForBot(player, gs);
  }
  if (!result || result.degraded) return evaluateBidOrCounterForBot(player, gs);
  if (isResultStale(expected, meta)) return null;
  return result;
}

async function shouldBotDeclareJokerAsync(player, gs, meta = {}) {
  const res = await evaluateBidOrCounterForBotAsync(player, gs, { ...(meta || {}), mode: 'declare' });
  if (res && typeof res === 'object' && res.declare !== undefined) return !!res.declare;
  if (res && typeof res === 'object' && typeof res.action === 'string') {
    return res.action === 'bid' || res.action === 'strengthen' || res.action === 'counter';
  }
  return shouldBotDeclareJoker(player, gs);
}

module.exports = {
  getAutoBuryCards,
  getAutoPlayCards,
  getHintCards,
  shouldBotDeclareJoker,
  evaluateBidOrCounterForBot,
  getAutoJokerClaimCount,
  getHintCardsAsync,
  getAutoBuryCardsAsync,
  evaluateBidOrCounterForBotAsync,
  shouldBotDeclareJokerAsync,
  isResultStale,
  syncFallbackHint
};
