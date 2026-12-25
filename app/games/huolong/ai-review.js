/**
 * 攉龙复盘 AI 关键手点评引擎（Stage 93 Wave 1-A）
 * - 纯数据输入 replay_data 快照；严禁闲家读取真实 bottomCards
 * - 通过 ai-worker-pool 取 AI 最优 bestPlay/bestScore，与玩家实际 actualPlay 同口径评分
 * - 评级：Δ<=3 good；3<Δ<=12 inaccuracy；12<Δ<=25 mistake；Δ>25 blunder
 * - 6 条确定性中文标签按优先级命中
 */
'use strict';
const rules = require('./rules');
const replayStore = require('./replay-store');
const aiTactics = require('./ai-tactics');
const hintAi = require('./hint-ai');
const cardUtils = require('./ai/card-utils');
const follow = require('./ai/follow-strategy');
const lead = require('./ai/lead-strategy');
const aiWorkerPool = require('./ai-worker-pool');

const SEAT_POS = ['top', 'left', 'bottom', 'right'];
const DEFAULT_REVIEW_OPTIONS = Object.freeze({
  isVip: true,
  algoVersion: 'v5',
  maxThinkMs: 60,
  worldCount: 4
});
const TAG_SAME_POINT_WASTE = '同点先出为大，浪费顶张大牌';
const TAG_MISS_RUFF_COVER = '对家该门断门，宜用小主毙掉让对家跑分';
const TAG_ENDGAME_BOSS = '残局提前交出唯一顶张主，影响最后一手保底';
const TAG_RISKY_THROW = '外面仍有更大牌，甩牌失败风险过高';
const TAG_GIFT_POINTS = '本墩无法赢下，宜少送分牌';

function cloneCard(card, fallbackId) {
  if (!card || typeof card !== 'object') return card;
  const expanded = replayStore.cardFromCompact(card);
  const out = { ...card, ...expanded };
  if (out.value === 'BJ' || out.jokerType === 'big') {
    out.suit = 'joker';
    out.value = 'BJ';
    out.isJoker = true;
    out.jokerType = 'big';
    out.score = 0;
  } else if (out.value === 'SJ' || out.jokerType === 'small') {
    out.suit = 'joker';
    out.value = 'SJ';
    out.isJoker = true;
    out.jokerType = 'small';
    out.score = 0;
  } else {
    if (out.isJoker === undefined) out.isJoker = false;
    if (!Number.isFinite(Number(out.score))) out.score = rules.getCardScore(out.value);
  }
  if (out.id === undefined || out.id === null || out.id === '') {
    out.id = fallbackId || `${out.suit || 'x'}|${out.value || out.jokerType || 'x'}`;
  }
  return out;
}

function createCanonicalDeckPool() {
  const byKey = new Map();
  const byId = new Map();
  for (const card of rules.createDeck()) {
    const k = cardKey(card);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(card);
    byId.set(card.id, card);
  }
  const usedIds = new Set();
  return {
    claim(card) {
      if (card && card.id && byId.has(card.id) && !usedIds.has(card.id)) {
        usedIds.add(card.id);
        return byId.get(card.id);
      }
      const k = cardKey(card);
      const bucket = byKey.get(k) || [];
      for (const cand of bucket) {
        if (!usedIds.has(cand.id)) {
          usedIds.add(cand.id);
          return cand;
        }
      }
      return null;
    }
  };
}

function normalizeReplayData(replayData) {
  if (!replayData || typeof replayData !== 'object') return replayData;
  const pool = createCanonicalDeckPool();
  const expandWithPool = (card, fallbackId, claimFromPool) => {
    if (!card || typeof card !== 'object') return card;
    const expanded = cloneCard(card, fallbackId);
    const hasCanonicalId = Boolean(card.id && !/^h\d+_|^t\d+_|^b_/.test(String(card.id)));
    if (hasCanonicalId) {
      pool.claim(expanded);
      return expanded;
    }
    if (claimFromPool) {
      const canonical = pool.claim(expanded);
      if (canonical) {
        return {
          ...expanded,
          id: canonical.id,
          suit: canonical.suit,
          value: canonical.value,
          score: canonical.score,
          isJoker: canonical.isJoker,
          ...(canonical.jokerType ? { jokerType: canonical.jokerType } : {}),
          deckIdx: canonical.deckIdx
        };
      }
    }
    return expanded;
  };

  // 先归一化已有 canonical id 的牌，再为缺失 id 的紧凑牌分配唯一 3 副牌 canonical id
  const bottomRaw = Array.isArray(replayData.bottomCards) ? replayData.bottomCards : null;
  const handsRaw = Array.isArray(replayData.initialHands) ? replayData.initialHands : [[], [], [], []];
  const initialHands = handsRaw.map((h, s) =>
    (Array.isArray(h) ? h.map((c, i) => expandWithPool(c, `h${s}_${i}`, true)) : [])
  );
  const bottomCards = bottomRaw
    ? bottomRaw.map((c, i) => expandWithPool(c, `b_${i}`, true))
    : replayData.bottomCards;

  // 为每席维护一份剩余手牌池，确保 tricks 中同花色同点数出牌复用该席 initialHands 的同一 canonical id
  const seatPools = initialHands.map((h) => h.slice());
  const takeFromSeatPool = (seat, card, fallbackId) => {
    const expanded = cloneCard(card, fallbackId);
    const hasOriginalId = Boolean(card && card.id);
    if (hasOriginalId) return expanded;
    const s = Number(seat);
    const sp = s >= 0 && s < seatPools.length ? seatPools[s] : null;
    if (sp) {
      const k = cardKey(expanded);
      const idx = sp.findIndex((c) => c && cardKey(c) === k);
      if (idx >= 0) {
        const matched = sp.splice(idx, 1)[0];
        return {
          ...expanded,
          id: matched.id,
          suit: matched.suit,
          value: matched.value,
          score: matched.score,
          isJoker: matched.isJoker,
          ...(matched.jokerType ? { jokerType: matched.jokerType } : {}),
          deckIdx: matched.deckIdx
        };
      }
    }
    return expandWithPool(card, fallbackId, true);
  };

  const tricks = Array.isArray(replayData.tricks)
    ? replayData.tricks.map((t, ti) => {
      if (!t || typeof t !== 'object') return t;
      return {
        ...t,
        plays: Array.isArray(t.plays)
          ? t.plays.map((p, pi) => {
            if (!p || typeof p !== 'object') return p;
            return {
              ...p,
              cards: Array.isArray(p.cards)
                ? p.cards.map((c, ci) => takeFromSeatPool(p.seat, c, `t${ti}_${pi}_${ci}`))
                : []
            };
          })
          : []
      };
    })
    : [];
  return {
    ...replayData,
    bottomCards,
    initialHands,
    tricks
  };
}

function cardKey(card) {
  if (!card) return '';
  if (card.value === 'BJ' || card.value === 'SJ') return `JOKER|${card.value}`;
  return `${card.suit || ''}|${card.value || ''}`;
}

function cloneCards(cards, prefix) {
  if (!Array.isArray(cards)) return [];
  return cards.map((c, i) => cloneCard(c, `${prefix}_${i}`));
}

function removeCardsFromList(list, toRemove) {
  const out = list.slice();
  for (const rem of toRemove || []) {
    if (!rem) continue;
    let idx = -1;
    if (rem.id !== undefined && rem.id !== null) idx = out.findIndex((c) => c && c.id === rem.id);
    if (idx < 0) {
      const k = cardKey(rem);
      idx = out.findIndex((c) => c && cardKey(c) === k);
    }
    if (idx >= 0) out.splice(idx, 1);
  }
  return out;
}

function resolveCardsFromHand(hand, cards) {
  const pool = hand.slice();
  const resolved = [];
  for (const c of cards || []) {
    let idx = -1;
    if (c && c.id !== undefined && c.id !== null) idx = pool.findIndex((h) => h && h.id === c.id);
    if (idx < 0) {
      const k = cardKey(c);
      idx = pool.findIndex((h) => h && cardKey(h) === k);
    }
    if (idx >= 0) {
      resolved.push(pool[idx]);
      pool.splice(idx, 1);
    } else {
      resolved.push(cloneCard(c, `unmatched_${cardKey(c)}`));
    }
  }
  return resolved;
}

function countRemainingHands(replayData, tricksBefore, currentPlays) {
  const initialHands = Array.isArray(replayData.initialHands) ? replayData.initialHands : [[], [], [], []];
  const counts = [0, 1, 2, 3].map((s) => (Array.isArray(initialHands[s]) ? initialHands[s].length : 0));
  const subtractPlay = (p) => {
    if (!p || p.seat === undefined || p.seat === null) return;
    const s = Number(p.seat);
    if (s < 0 || s > 3) return;
    counts[s] = Math.max(0, counts[s] - (Array.isArray(p.cards) ? p.cards.length : 0));
  };
  for (const t of tricksBefore) {
    for (const p of (t && Array.isArray(t.plays) ? t.plays : [])) subtractPlay(p);
  }
  for (const p of currentPlays) subtractPlay(p);
  return counts;
}

function buildPositionView(replayData, seat, trickIndex, playIndex, _alreadyNormalized = false) {
  if (!replayData || typeof replayData !== 'object') throw new Error('replayData 无效');
  const normalized = _alreadyNormalized ? replayData : normalizeReplayData(replayData);
  const tricks = Array.isArray(normalized.tricks) ? normalized.tricks : [];
  const trick = tricks[trickIndex];
  if (!trick || !Array.isArray(trick.plays)) throw new Error(`无效 trickIndex: ${trickIndex}`);
  if (playIndex < 0 || playIndex >= trick.plays.length) throw new Error(`无效 playIndex: ${playIndex}`);
  const bankerSeat = Number(normalized.bankerSeat);
  if (!Number.isInteger(bankerSeat) || bankerSeat < 0 || bankerSeat > 3) throw new Error('replayData.bankerSeat 无效');
  if (!Number.isInteger(Number(seat)) || Number(seat) < 0 || Number(seat) > 3) throw new Error('seat 无效');
  const seatNum = Number(seat);
  const trumpSuit = normalized.trumpSuit;
  const trumpRank = normalized.trumpRank;
  const initialHands = Array.isArray(normalized.initialHands) ? normalized.initialHands : [[], [], [], []];
  const tricksBefore = tricks.slice(0, trickIndex);
  const currentPlaysRaw = trick.plays.slice(0, playIndex);
  const actualPlayEntry = trick.plays[playIndex];
  const actualCardsRaw = Array.isArray(actualPlayEntry.cards) ? actualPlayEntry.cards : [];

  // myHand = initialHands[seat] 扣除此前该席位已出的牌
  const myInitial = cloneCards(initialHands[seat] || [], `h${seat}`);
  const myPlayedBefore = [];
  for (const t of tricksBefore) {
    for (const p of (t && Array.isArray(t.plays) ? t.plays : [])) {
      if (Number(p.seat) === seatNum) myPlayedBefore.push(...(p.cards || []));
    }
  }
  for (const p of currentPlaysRaw) {
    if (Number(p.seat) === seatNum) myPlayedBefore.push(...(p.cards || []));
  }
  const myHand = removeCardsFromList(myInitial, myPlayedBefore);
  const actualCards = resolveCardsFromHand(myHand, actualCardsRaw);

  const counts = countRemainingHands(normalized, tricksBefore, currentPlaysRaw);
  const handCounts = {};
  const seatHandCounts = {};
  for (let s = 0; s < 4; s++) {
    handCounts[SEAT_POS[s]] = counts[s];
    seatHandCounts[SEAT_POS[s]] = counts[s];
  }
  // 当前玩家 handCounts 应含本人当前手牌
  handCounts[SEAT_POS[seatNum]] = myHand.length;

  const playedHistory = tricksBefore.map((t) => {
    const plays = (Array.isArray(t.plays) ? t.plays : []).map((p, idx) => ({
      seat: Number(p.seat),
      position: SEAT_POS[Number(p.seat)],
      cards: cloneCards(p.cards || [], `t${t.index}_${idx}`)
    }));
    const first = plays[0] || null;
    return {
      leader: first ? first.seat : Number(t.leader),
      leaderPosition: first ? first.position : SEAT_POS[Number(t.leader)],
      plays,
      cards: plays.reduce((all, p) => all.concat(p.cards), [])
    };
  });
  const roundPlays = currentPlaysRaw.map((p, idx) => ({
    seat: Number(p.seat),
    position: SEAT_POS[Number(p.seat)],
    cards: cloneCards(p.cards || [], `c${trickIndex}_${idx}`)
  }));
  const isBankerSeat = seatNum === bankerSeat;
  const bottomRaw = Array.isArray(normalized.bottomCards) ? normalized.bottomCards : [];
  const publicBottom = bottomRaw.some((c) => c && (c.jokerType === 'big' || c.value === 'BJ')) ? bottomRaw : null;
  const bottomForSeat = isBankerSeat ? bottomRaw : null;
  const visibleBottom = isBankerSeat ? bottomRaw : publicBottom;
  const idleScore = trickIndex > 0 && tricks[trickIndex - 1] && Number.isFinite(Number(tricks[trickIndex - 1].idleScoreAfter))
    ? Number(tricks[trickIndex - 1].idleScoreAfter)
    : 0;
  const position = SEAT_POS[seatNum];
  const player = { position, seat: seatNum, hand: myHand };
  const gs = {
    trumpSuit,
    trumpRank,
    currentLevel: trumpRank,
    bankerSeat,
    bankerPosition: SEAT_POS[bankerSeat],
    mySeat: seatNum,
    idleScore,
    playedHistory,
    roundPlays,
    currentTrick: roundPlays.length > 0
      ? { leader: roundPlays[0].position, leaderSeat: roundPlays[0].seat, plays: roundPlays }
      : null,
    handCounts,
    seatHandCounts,
    bottomCards: bottomForSeat,
    visibleBottomCards: visibleBottom,
    bottomBigJokers: isBankerSeat ? bottomRaw.filter((c) => c && (c.jokerType === 'big' || c.value === 'BJ')).length : 0,
    callHistory: [],
    eventLoopLagMs: 0,
    hand: myHand
  };
  return {
    player,
    gs,
    myHand,
    actualCards,
    actualEntrySeat: Number(actualPlayEntry.seat),
    position,
    seatNum,
    bankerSeat,
    trickIndex,
    playIndex
  };
}

function pointsOf(cards) {
  return (cards || []).reduce((s, c) => s + rules.getCardScore(c && c.value), 0);
}

// 统一等效桌面分量纲：常规区间保持 1:1，极端牌力惩罚项（getPlayPower 量纲 ~10000）软压缩避免 Δ 失真
function toEquivalentScore(utility) {
  const u = Number.isFinite(utility) ? utility : 0;
  const LIMIT = 50;
  const CAP = 30;
  const mag = Math.abs(u);
  if (mag <= LIMIT) return u;
  const sign = u < 0 ? -1 : 1;
  return sign * (LIMIT + CAP * Math.tanh((mag - LIMIT) / 200));
}

function playSignatureByKey(cards) {
  return (cards || []).map(cardKey).sort().join('|');
}

function prepareEvaluator(player, gs, options) {
  const opts = { ...DEFAULT_REVIEW_OPTIONS, ...(options || {}) };
  const algoVersion = cardUtils.resolveAlgoVersion(opts);
  const flags = cardUtils.getAlgoFlags(algoVersion);
  const W = cardUtils.resolveWeights(opts);
  const memory = follow.buildPublicMemory(player, gs);
  const situation = follow.analyzeScoreSituation(player, gs, memory);
  const remainingActors = cardUtils.getRemainingActors(player.position, gs.roundPlays).remainingActors;
  const switches = cardUtils.resolveStage90Flags(gs, opts);
  const algoActive = !!flags.useC;
  const enableStage90Tactics = switches.enableTactics && algoActive;
  const enableStage90Pimc = switches.enablePimc && algoActive;
  const seats = cardUtils.getStage90Seats(player, gs);
  let belief = null;
  let urgency = 1;
  if (enableStage90Tactics || enableStage90Pimc) {
    belief = cardUtils.buildStage90Belief(player, gs, memory);
    if (enableStage90Tactics && belief) {
      cardUtils.mergeBeliefIntoMemory(memory, belief);
      const idleScore = Number(gs.idleScore) || 0;
      const remainingUnseen = (memory.remainingOutsideScore || 0) + (memory.tableScore || 0);
      urgency = aiTactics.calcThresholdUrgency(idleScore, remainingUnseen, opts.thresholds);
    }
  }
  const stage90Eval = {
    enableTactics: enableStage90Tactics,
    enablePimc: enableStage90Pimc,
    legacyLeadBonus: switches.legacyLeadBonus,
    enableBayesian: switches.enableBayesian,
    enableEquivTt: switches.enableEquivTt,
    enableMidPimc: switches.enableMidPimc,
    enableBid: switches.enableBid,
    belief,
    urgency,
    mySeat: seats.mySeat,
    bankerSeat: seats.bankerSeat
  };
  const candidates = lead.generateCandidates(player, gs, memory, algoVersion);
  const bySig = new Map();
  for (const cand of candidates) {
    if (cand && Array.isArray(cand.cards)) bySig.set(playSignatureByKey(cand.cards), cand);
  }
  const roundPlays = gs.roundPlays || [];
  const leadIsMain = roundPlays.length > 0 && roundPlays[0].cards && roundPlays[0].cards.length > 0
    ? rules.isMainCard(roundPlays[0].cards[0], gs.trumpSuit, gs.currentLevel)
    : false;
  const leadBucket = roundPlays.length > 0 && roundPlays[0].cards && roundPlays[0].cards.length > 0
    ? (leadIsMain ? '__main__' : roundPlays[0].cards[0].suit)
    : null;
  const inferKind = (cards) => {
    if (roundPlays.length === 0) return cards.length > 1 ? 'lead_multi' : 'lead_single';
    const bucket = cardUtils.getBucket(cards[0], gs.trumpSuit, gs.currentLevel);
    const allMain = cards.every((c) => rules.isMainCard(c, gs.trumpSuit, gs.currentLevel));
    if (bucket !== leadBucket && allMain) return 'ruff_min';
    if (bucket !== leadBucket) return 'pad_small';
    return 'beat_mid';
  };
  const evaluate = (cards) => {
    if (!Array.isArray(cards) || cards.length === 0) return 0;
    const sig = playSignatureByKey(cards);
    const cand = bySig.get(sig) || { cards, kind: inferKind(cards) };
    const res = lead.evaluateCandidateAnalytically(
      cand, player, gs, memory, situation, remainingActors, algoVersion, W, null, stage90Eval
    );
    return toEquivalentScore(Number.isFinite(res && res.utility) ? res.utility : 0);
  };
  return { opts, algoVersion, memory, situation, remainingActors, stage90Eval, belief, evaluate };
}

function hasCardA(cards) {
  return (cards || []).some((c) => c && c.value === 'A');
}

function isAllTrump(cards, gs) {
  return Array.isArray(cards) && cards.length > 0 &&
    cards.every((c) => c && rules.isMainCard(c, gs.trumpSuit, gs.currentLevel));
}

function isAbsoluteBossTrumpCard(card, hand, memory, gs) {
  if (!card || !rules.isMainCard(card, gs.trumpSuit, gs.currentLevel)) return false;
  const p = rules.getCardPower(card, gs.trumpSuit, gs.currentLevel);
  const unknownMain = (memory && memory.unknownByBucket && memory.unknownByBucket.__main__) || [];
  if (unknownMain.some((u) => u && rules.getCardPower(u, gs.trumpSuit, gs.currentLevel) > p)) return false;
  if ((hand || []).some((c) => c && c.id !== card.id && rules.isMainCard(c, gs.trumpSuit, gs.currentLevel) &&
    rules.getCardPower(c, gs.trumpSuit, gs.currentLevel) > p)) return false;
  return true;
}

function formatCards(cards) {
  return (cards || []).map((c) => {
    if (!c) return '';
    if (c.jokerType === 'big' || c.value === 'BJ') return '大王';
    if (c.jokerType === 'small' || c.value === 'SJ') return '小王';
    return `${rules.SUIT_NAMES[c.suit] || c.suit || ''}${c.value || ''}`;
  }).filter(Boolean).join('、');
}

function gradeForDelta(delta) {
  if (delta <= 3) return 'good';
  if (delta <= 12) return 'inaccuracy';
  if (delta <= 25) return 'mistake';
  return 'blunder';
}

function buildTagReason(ctx) {
  const { player, gs, memory, belief, myHand, actualCards, bestCards, delta } = ctx;
  const roundPlays = gs.roundPlays || [];
  const trickCtx = {
    trumpSuit: gs.trumpSuit,
    currentLevel: gs.currentLevel,
    leadCards: roundPlays.length > 0 && roundPlays[0].cards ? roundPlays[0].cards : null
  };
  const winnerInfo = roundPlays.length > 0 ? cardUtils.findCurrentRoundWinner(roundPlays, gs.trumpSuit, gs.currentLevel) : null;
  const actualBeats = winnerInfo ? cardUtils.strictlyBeats(actualCards, winnerInfo.play.cards, trickCtx) : true;
  const leadCards = roundPlays.length > 0 && roundPlays[0].cards ? roundPlays[0].cards : null;
  const leadIsMain = leadCards && leadCards.length > 0 ? rules.isMainCard(leadCards[0], gs.trumpSuit, gs.currentLevel) : false;
  const leadBucket = leadCards && leadCards.length > 0 ? (leadIsMain ? '__main__' : leadCards[0].suit) : null;
  const bestMain = isAllTrump(bestCards, gs);

  // 1. 同点浪大牌：非领出跟同花色，actual 含 A 且无法严格压制，best 出更小同花色牌
  if (winnerInfo && !actualBeats && leadBucket && leadBucket !== '__main__' &&
    hasCardA(actualCards) && actualCards.length > 0 &&
    actualCards.every((c) => rules.isMainCard(c, gs.trumpSuit, gs.currentLevel) || c.suit === leadCards[0].suit) &&
    bestCards.length > 0 && !hasCardA(bestCards) &&
    bestCards.every((c) => rules.isMainCard(c, gs.trumpSuit, gs.currentLevel) || c.suit === leadCards[0].suit)) {
    return { tag: TAG_SAME_POINT_WASTE, reason: TAG_SAME_POINT_WASTE };
  }

  // 2. 漏主毙掩护跑分：上家领副牌、对家断门且尚未出牌、我方长主(>=4)、best 小主毙而 actual 垫副牌
  if (leadCards && !leadIsMain && roundPlays.length > 0) {
    const partnerPos = cardUtils.getPartnerPos(player.position);
    const partnerSeatIdx = SEAT_POS.indexOf(partnerPos);
    const partnerPlayed = roundPlays.some((p) => Number(p.seat) === partnerSeatIdx);
    const partnerVoid = !!(partnerPos && memory.knownVoids && memory.knownVoids[partnerPos] &&
      memory.knownVoids[partnerPos].has(leadBucket));
    let partnerVoidFallback = false;
    if (!partnerVoid && belief && belief.voidSuits && belief.voidSuits[partnerSeatIdx]) {
      partnerVoidFallback = belief.voidSuits[partnerSeatIdx].has(leadBucket);
    }
    const myTrumpCount = (myHand || []).filter((c) => c && rules.isMainCard(c, gs.trumpSuit, gs.currentLevel)).length;
    if (!partnerPlayed && (partnerVoid || partnerVoidFallback) && myTrumpCount >= 4 &&
      bestMain && bestCards.length > 0 && actualCards.some((c) => !rules.isMainCard(c, gs.trumpSuit, gs.currentLevel))) {
      return { tag: TAG_MISS_RUFF_COVER, reason: TAG_MISS_RUFF_COVER };
    }
  }

  // 3. 保底失误：残局 hand<=6 非最后一手，actual 提前交出唯一绝对顶张主，best 保留
  if (myHand.length <= 6 && actualCards.length < myHand.length && actualCards.length > 0) {
    const masters = myHand.filter((c) => isAbsoluteBossTrumpCard(c, myHand, memory, gs));
    if (masters.length === 1) {
      const bossId = masters[0].id;
      const actualUses = actualCards.some((c) => c && c.id === bossId);
      const bestKeeps = !bestCards.some((c) => c && c.id === bossId);
      if (actualUses && bestKeeps) {
        return { tag: TAG_ENDGAME_BOSS, reason: TAG_ENDGAME_BOSS };
      }
    }
  }

  // 4. 高风险盲目甩牌：actual 多组件甩牌且 evaluateThrowRisk P_fail>0.25，best 稳健单牌型
  const actualGroups = cardUtils.groupIdenticalCards(actualCards);
  if (actualGroups.length >= 2 && bestCards.length > 0 && cardUtils.groupIdenticalCards(bestCards).length === 1) {
    const risk = aiTactics.evaluateThrowRisk(actualGroups, belief, { trumpSuit: gs.trumpSuit, trumpRank: gs.trumpRank });
    if (Number.isFinite(risk) && risk <= -100) {
      return { tag: TAG_RISKY_THROW, reason: TAG_RISKY_THROW };
    }
  }

  // 5. 白送分给敌方：无法赢墩且当前赢家为敌方，actual 比 best 多送 >=5 分
  if (winnerInfo && !actualBeats && !cardUtils.isPartnerPlay(winnerInfo.play, player)) {
    const actualPts = pointsOf(actualCards);
    const bestPts = pointsOf(bestCards);
    if (actualPts - bestPts >= 5) {
      return { tag: TAG_GIFT_POINTS, reason: TAG_GIFT_POINTS };
    }
  }

  // 6. 兜底
  const reason = `推荐改出 [${formatCards(bestCards)}]，预计多赚约 ${Math.round(delta)} 等效分`;
  return { tag: reason, reason };
}

function analyzeStepDirect(args = {}) {
  const replayData = normalizeReplayData(args.replayData);
  const seat = Number(args.seat);
  const trickIndex = Number(args.trickIndex);
  const playIndex = Number(args.playIndex);
  const view = buildPositionView(replayData, seat, trickIndex, playIndex, true);
  const { player, gs, myHand, actualCards } = view;
  const opts = { ...DEFAULT_REVIEW_OPTIONS, ...(args.options || {}) };
  const hintRes = hintAi.computeVipHint(player, gs, opts);
  const bestIds = new Set(Array.isArray(hintRes && hintRes.cardIds) ? hintRes.cardIds : []);
  let bestCards = myHand.filter((c) => c && bestIds.has(c.id));
  if (bestCards.length === 0) {
    // 防御：worker/hint 返回异常时退回实际出牌，delta=0
    bestCards = actualCards.slice();
  }
  const evaluator = prepareEvaluator(player, gs, opts);
  const bestScore = evaluator.evaluate(bestCards);
  const actualScore = evaluator.evaluate(actualCards);
  let delta = bestScore - actualScore;
  if (!Number.isFinite(delta)) delta = 0;
  if (delta < 0) delta = 0;
  delta = Math.round(delta * 1000) / 1000;
  const grade = gradeForDelta(delta);
  const tr = buildTagReason({
    player,
    gs,
    memory: evaluator.memory,
    belief: evaluator.belief,
    myHand,
    actualCards,
    bestCards,
    delta
  });
  return {
    grade,
    delta,
    bestCards,
    actualCards,
    tag: tr.tag,
    reason: tr.reason
  };
}

function analyzeSummaryDirect(args = {}) {
  const replayData = normalizeReplayData(args.replayData);
  const seat = Number(args.seat);
  if (!replayData || typeof replayData !== 'object') throw new Error('replayData 无效');
  const tricks = Array.isArray(replayData.tricks) ? replayData.tricks : [];
  if (!Number.isInteger(seat) || seat < 0 || seat > 3) throw new Error('seat 无效');
  let totalMoves = 0;
  let blunders = 0;
  let mistakes = 0;
  const moments = [];
  for (let ti = 0; ti < tricks.length; ti++) {
    const plays = tricks[ti] && Array.isArray(tricks[ti].plays) ? tricks[ti].plays : [];
    for (let pi = 0; pi < plays.length; pi++) {
      if (Number(plays[pi] && plays[pi].seat) !== seat) continue;
      totalMoves++;
      let step;
      try {
        step = analyzeStepDirect({
          replayData,
          seat,
          trickIndex: ti,
          playIndex: pi,
          options: args.options
        });
      } catch (_e) {
        continue;
      }
      if (step.grade === 'blunder') blunders++;
      else if (step.grade === 'mistake') mistakes++;
      if (step.delta > 3) {
        moments.push({
          trickIndex: ti,
          playIndex: pi,
          grade: step.grade,
          delta: step.delta,
          actualCards: step.actualCards,
          bestCards: step.bestCards,
          tag: step.tag,
          reason: step.reason
        });
      }
    }
  }
  moments.sort((a, b) => b.delta - a.delta || a.trickIndex - b.trickIndex || a.playIndex - b.playIndex);
  return {
    seat,
    totalMoves,
    blunders,
    mistakes,
    keyMoments: moments.slice(0, 5)
  };
}

function sanitizeReplayForSeat(replayData, seat) {
  if (!replayData || typeof replayData !== 'object') return replayData;
  const bankerSeat = Number(replayData.bankerSeat);
  const seatNum = Number(seat);
  if (Number.isInteger(bankerSeat) && Number.isInteger(seatNum) && seatNum !== bankerSeat) {
    return { ...replayData, bottomCards: null };
  }
  return replayData;
}

function analyzePayloadDirect(payload = {}) {
  const mode = payload.mode || (payload.trickIndex === undefined ? 'summary' : 'step');
  if (mode === 'summary') {
    return analyzeSummaryDirect(payload);
  }
  return analyzeStepDirect(payload);
}

async function callReviewWorker(args, mode) {
  const payload = {
    mode,
    replayData: sanitizeReplayForSeat(args.replayData, args.seat),
    seat: Number(args.seat),
    trickIndex: args.trickIndex !== undefined ? Number(args.trickIndex) : undefined,
    playIndex: args.playIndex !== undefined ? Number(args.playIndex) : undefined,
    options: args.options
  };
  const timeoutMs = Number.isFinite(Number(args.timeoutMs)) && Number(args.timeoutMs) > 0
    ? Number(args.timeoutMs)
    : (mode === 'summary' ? 8000 : 3000);
  try {
    const res = await aiWorkerPool.requestAiDecision({ type: 'review', payload }, { timeoutMs });
    if (res && !res.degraded) return res;
  } catch (_e) {
    // fall through to direct sync
  }
  return null;
}

// 契约主入口保持同步返回（server.js 路由为同步绑定）；同时提供 *Async 走独立线程池
function analyzeStep(args = {}) {
  return analyzeStepDirect(args);
}

function analyzeSummary(args = {}) {
  return analyzeSummaryDirect(args);
}

async function analyzeStepAsync(args = {}) {
  const viaWorker = await callReviewWorker(args, 'step');
  if (viaWorker) return viaWorker;
  return analyzeStepDirect(args);
}

async function analyzeSummaryAsync(args = {}) {
  const viaWorker = await callReviewWorker(args, 'summary');
  if (viaWorker) return viaWorker;
  return analyzeSummaryDirect(args);
}

module.exports = {
  analyzeStep,
  analyzeSummary,
  analyzeStepAsync,
  analyzeSummaryAsync,
  analyzeStepDirect,
  analyzeSummaryDirect,
  analyzePayloadDirect,
  buildPositionView,
  normalizeReplayData,
  formatCards
};
