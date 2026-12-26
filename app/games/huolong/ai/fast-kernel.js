// 攉龙 AI 零分配整数规则内核（Stage 110）：严格对齐 rules.js 与 settlement.js
'use strict';

const MOVE_TYPE = Object.freeze({
  INVALID: 0,
  SINGLE: 1,
  PAIR: 2,
  TRIPLE: 3
});

const SUIT_INDEX = Object.freeze({ spade: 0, heart: 1, diamond: 2, club: 3 });
const VALUE_INDEX = Object.freeze({
  '2': 0, '3': 1, '4': 2, '5': 3, '6': 4, '7': 5, '8': 6,
  '9': 7, '10': 8, 'J': 9, 'Q': 10, 'K': 11, 'A': 12
});
const VALUE_RANK_BY_IDX = Object.freeze([13, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

const CARD_POINTS = new Uint8Array(54);
for (let s = 0; s < 4; s++) {
  CARD_POINTS[s * 13 + 3] = 5;   // '5'
  CARD_POINTS[s * 13 + 8] = 10;  // '10'
  CARD_POINTS[s * 13 + 11] = 10; // 'K'
}

// 整数出牌编码（20位）：len(18..19) | c2(12..17) | c1(6..11) | c0(0..5)，升序 c0<=c1<=c2
function encodeMove1(c0) {
  return (1 << 18) | (c0 & 63);
}

function encodeMove2(a, b) {
  const c0 = a <= b ? a : b;
  const c1 = a <= b ? b : a;
  return (2 << 18) | ((c1 & 63) << 6) | (c0 & 63);
}

function encodeMove3(a, b, c) {
  let c0 = a;
  let c1 = b;
  let c2 = c;
  if (c0 > c1) { const t = c0; c0 = c1; c1 = t; }
  if (c1 > c2) { const t = c1; c1 = c2; c2 = t; }
  if (c0 > c1) { const t = c0; c0 = c1; c1 = t; }
  return (3 << 18) | ((c2 & 63) << 12) | ((c1 & 63) << 6) | (c0 & 63);
}

function moveLen(moveCode) { return (moveCode >>> 18) & 3; }
function moveC0(moveCode) { return moveCode & 63; }
function moveC1(moveCode) { return (moveCode >>> 6) & 63; }
function moveC2(moveCode) { return (moveCode >>> 12) & 63; }

function cardToId(card) {
  if (!card) return -1;
  if (card.jokerType === 'small' || card.value === 'SJ') return 52;
  if (card.jokerType === 'big' || card.value === 'BJ') return 53;
  const sIdx = SUIT_INDEX[card.suit];
  const vIdx = VALUE_INDEX[String(card.value)];
  if (sIdx === undefined || vIdx === undefined) return -1;
  return sIdx * 13 + vIdx;
}

function cardsToCounts(cards, outCounts) {
  const counts = outCounts || new Uint8Array(54);
  if (outCounts) counts.fill(0);
  if (Array.isArray(cards)) {
    for (let i = 0; i < cards.length; i++) {
      const id = cardToId(cards[i]);
      if (id >= 0 && id < 54) counts[id]++;
    }
  }
  return counts;
}

function cardsToMoveCode(cards) {
  if (!Array.isArray(cards)) return 0;
  const len = cards.length;
  if (len === 1) {
    const c0 = cardToId(cards[0]);
    return c0 >= 0 ? encodeMove1(c0) : 0;
  }
  if (len === 2) {
    const c0 = cardToId(cards[0]);
    const c1 = cardToId(cards[1]);
    return (c0 >= 0 && c1 >= 0) ? encodeMove2(c0, c1) : 0;
  }
  if (len === 3) {
    const c0 = cardToId(cards[0]);
    const c1 = cardToId(cards[1]);
    const c2 = cardToId(cards[2]);
    return (c0 >= 0 && c1 >= 0 && c2 >= 0) ? encodeMove3(c0, c1, c2) : 0;
  }
  return 0;
}

function moveCodeToCards(moveCode, handCards) {
  const len = moveLen(moveCode);
  if (len === 0 || !Array.isArray(handCards)) return [];
  const need0 = moveC0(moveCode);
  const need1 = len >= 2 ? moveC1(moveCode) : -1;
  const need2 = len >= 3 ? moveC2(moveCode) : -1;
  const used = new Uint8Array(handCards.length);
  const out = [];
  const claim = (targetId) => {
    for (let i = 0; i < handCards.length; i++) {
      if (used[i] === 0 && cardToId(handCards[i]) === targetId) {
        used[i] = 1;
        out.push(handCards[i]);
        return true;
      }
    }
    return false;
  };
  if (!claim(need0)) return [];
  if (len >= 2 && !claim(need1)) return [];
  if (len >= 3 && !claim(need2)) return [];
  return out;
}

function applyMoveInPlace(handCounts, moveCode) {
  const len = (moveCode >>> 18) & 3;
  handCounts[moveCode & 63]--;
  if (len >= 2) handCounts[(moveCode >>> 6) & 63]--;
  if (len >= 3) handCounts[(moveCode >>> 12) & 63]--;
}

function undoMoveInPlace(handCounts, moveCode) {
  const len = (moveCode >>> 18) & 3;
  handCounts[moveCode & 63]++;
  if (len >= 2) handCounts[(moveCode >>> 6) & 63]++;
  if (len >= 3) handCounts[(moveCode >>> 12) & 63]++;
}

function movePoints(moveCode) {
  const len = (moveCode >>> 18) & 3;
  let pts = CARD_POINTS[moveCode & 63];
  if (len >= 2) pts += CARD_POINTS[(moveCode >>> 6) & 63];
  if (len >= 3) pts += CARD_POINTS[(moveCode >>> 12) & 63];
  return pts;
}

function createKernelMeta(trumpSuit, levelRank) {
  const tSuitIdx = (trumpSuit && SUIT_INDEX[trumpSuit] !== undefined) ? SUIT_INDEX[trumpSuit] : -1;
  const lvlIdx = (levelRank !== undefined && levelRank !== null && VALUE_INDEX[String(levelRank)] !== undefined)
    ? VALUE_INDEX[String(levelRank)]
    : -1;

  const isTrump = new Uint8Array(54);
  const effSuit = new Uint8Array(54); // 0..3 副花色, 4 主牌桶
  const power = new Int16Array(54);
  const suitLists = [[], [], [], [], []];

  for (let id = 0; id < 54; id++) {
    if (id === 53) {
      isTrump[id] = 1;
      effSuit[id] = 4;
      power[id] = 10000;
    } else if (id === 52) {
      isTrump[id] = 1;
      effSuit[id] = 4;
      power[id] = 9000;
    } else {
      const s = (id / 13) | 0;
      const v = id - s * 13;
      const isLvl = (v === lvlIdx);
      const isTwo = (v === 0);
      const isTSuit = (s === tSuitIdx);
      if (isLvl || isTwo || isTSuit) {
        isTrump[id] = 1;
        effSuit[id] = 4;
        if (isLvl && isTSuit) power[id] = 8000;
        else if (isLvl) power[id] = 7000;
        else if (isTwo && isTSuit) power[id] = 6000;
        else if (isTwo) power[id] = 5500;
        else power[id] = 5000 + VALUE_RANK_BY_IDX[v];
      } else {
        isTrump[id] = 0;
        effSuit[id] = s;
        power[id] = VALUE_RANK_BY_IDX[v];
      }
    }
    suitLists[effSuit[id]].push(id);
  }

  const bucketIds = suitLists.map(arr => Uint8Array.from(arr));
  return Object.freeze({
    trumpSuit: trumpSuit || null,
    trumpSuitIdx: tSuitIdx,
    levelRank: levelRank !== undefined && levelRank !== null ? String(levelRank) : null,
    levelIdx: lvlIdx,
    isTrump,
    effSuit,
    power,
    points: CARD_POINTS,
    bucketIds
  });
}

function classifyMove(moveCode, _meta) {
  const len = (moveCode >>> 18) & 3;
  if (len === 1) return MOVE_TYPE.SINGLE;
  if (len === 2) {
    return (moveCode & 63) === ((moveCode >>> 6) & 63) ? MOVE_TYPE.PAIR : MOVE_TYPE.INVALID;
  }
  if (len === 3) {
    const c0 = moveCode & 63;
    return (c0 === ((moveCode >>> 6) & 63) && c0 === ((moveCode >>> 12) & 63)) ? MOVE_TYPE.TRIPLE : MOVE_TYPE.INVALID;
  }
  return MOVE_TYPE.INVALID;
}

function generateLegalLeadMoves(handCounts, _meta, outBuf) {
  let n = 0;
  for (let id = 0; id < 54; id++) {
    const cnt = handCounts[id];
    if (cnt >= 1) {
      outBuf[n++] = encodeMove1(id);
      if (cnt >= 2) {
        outBuf[n++] = encodeMove2(id, id);
        if (cnt >= 3) {
          outBuf[n++] = encodeMove3(id, id, id);
        }
      }
    }
  }
  return n;
}

// 严格对齐 rules.validatePlay：张数===首家、手牌多重集合子集、有同有效花色必先出满
function isLegalFollowMove(handCounts, leadMoveCode, moveCode, meta) {
  const need = (leadMoveCode >>> 18) & 3;
  const len = (moveCode >>> 18) & 3;
  if (need === 0 || len !== need) return false;

  const c0 = moveCode & 63;
  const c1 = len >= 2 ? ((moveCode >>> 6) & 63) : -1;
  const c2 = len >= 3 ? ((moveCode >>> 12) & 63) : -1;
  if (c0 > 53) return false;
  if (len >= 2 && (c1 > 53 || c1 < c0)) return false;
  if (len >= 3 && (c2 > 53 || c2 < c1)) return false;

  // 校验重复牌张数量 <= handCounts[id]（零分配）
  if (len === 1) {
    if (handCounts[c0] < 1) return false;
  } else if (len === 2) {
    if (c0 === c1) {
      if (handCounts[c0] < 2) return false;
    } else if (handCounts[c0] < 1 || handCounts[c1] < 1) {
      return false;
    }
  } else {
    if (c0 === c2) {
      if (handCounts[c0] < 3) return false;
    } else if (c0 === c1) {
      if (handCounts[c0] < 2 || handCounts[c2] < 1) return false;
    } else if (c1 === c2) {
      if (handCounts[c0] < 1 || handCounts[c1] < 2) return false;
    } else if (handCounts[c0] < 1 || handCounts[c1] < 1 || handCounts[c2] < 1) {
      return false;
    }
  }

  const effSuit = meta.effSuit;
  const leadSuit = effSuit[leadMoveCode & 63];
  const bucket = meta.bucketIds[leadSuit];
  let matchInHand = 0;
  for (let i = 0; i < bucket.length; i++) {
    matchInHand += handCounts[bucket[i]];
  }
  if (matchInHand > 0) {
    let matchInPlay = effSuit[c0] === leadSuit ? 1 : 0;
    if (len >= 2 && effSuit[c1] === leadSuit) matchInPlay++;
    if (len >= 3 && effSuit[c2] === leadSuit) matchInPlay++;
    const req = matchInHand < need ? matchInHand : need;
    if (matchInPlay < req) return false;
  }
  return true;
}

// 零分配、无模块级可变状态、可重入的跟牌枚举（迭代 1/2/3 张，对齐 rules.validatePlay）
function writeFollowMove(code, pass, leadSuit, isTrump, outBuf, n, _cap) {
  if (pass < 0) {
    outBuf[n] = code;
    return n + 1;
  }
  const len = (code >>> 18) & 3;
  const c0 = code & 63;
  const c1 = len >= 2 ? ((code >>> 6) & 63) : c0;
  const c2 = len >= 3 ? ((code >>> 12) & 63) : c0;
  const isRuffPair = (leadSuit !== 4 && len >= 2 && isTrump[c0] === 1 && c0 === c1 && (len === 2 || c0 === c2));
  const tier = isRuffPair ? 0 : (movePoints(code) === 0 ? 1 : 2);
  if (tier === pass) {
    outBuf[n] = code;
    return n + 1;
  }
  return n;
}

function generateLegalFollowMoves(handCounts, leadMoveCode, meta, outBuf, maxMoves) {
  const need = (leadMoveCode >>> 18) & 3;
  if (need === 0) return 0;

  const effSuit = meta.effSuit;
  const isTrump = meta.isTrump;
  const leadSuit = effSuit[leadMoveCode & 63];
  const bucket = meta.bucketIds[leadSuit];
  const bLen = bucket.length;

  let totalMatch = 0;
  for (let i = 0; i < bLen; i++) totalMatch += handCounts[bucket[i]];

  let totalCards = 0;
  for (let id = 0; id < 54; id++) totalCards += handCounts[id];
  if (totalCards < need) return 0;

  const cap = (typeof maxMoves === 'number' && maxMoves > 0) ? Math.min(maxMoves, outBuf.length) : outBuf.length;
  const noTrunc = (need === 1 || totalCards <= 10 || !(typeof maxMoves === 'number' && maxMoves > 0));
  const reqMatch = totalMatch < need ? totalMatch : need;
  const needOther = need - reqMatch;

  let fixed0 = -1;
  let fixed1 = -1;
  if (needOther > 0 && reqMatch > 0) {
    for (let i = 0; i < bLen; i++) {
      const id = bucket[i];
      const cnt = handCounts[id];
      if (cnt >= 1) {
        if (fixed0 < 0) fixed0 = id;
        else if (fixed1 < 0) fixed1 = id;
        if (cnt >= 2 && reqMatch >= 2 && fixed1 < 0) fixed1 = id;
      }
    }
  }

  let n = 0;
  const pStart = noTrunc ? -1 : 0;
  const pEnd = noTrunc ? -1 : 2;
  for (let pass = pStart; pass <= pEnd && n < cap; pass++) {
    if (needOther === 0) {
      if (need === 1) {
        for (let i = 0; i < bLen && n < cap; i++) {
          const a = bucket[i];
          if (handCounts[a] >= 1) n = writeFollowMove(encodeMove1(a), pass, leadSuit, isTrump, outBuf, n, cap);
        }
      } else if (need === 2) {
        for (let i = 0; i < bLen && n < cap; i++) {
          const a = bucket[i];
          const ca = handCounts[a];
          if (ca === 0) continue;
          if (ca >= 2) n = writeFollowMove(encodeMove2(a, a), pass, leadSuit, isTrump, outBuf, n, cap);
          for (let j = i + 1; j < bLen && n < cap; j++) {
            const b = bucket[j];
            if (handCounts[b] >= 1) n = writeFollowMove(encodeMove2(a, b), pass, leadSuit, isTrump, outBuf, n, cap);
          }
        }
      } else {
        for (let i = 0; i < bLen && n < cap; i++) {
          const a = bucket[i];
          const ca = handCounts[a];
          if (ca === 0) continue;
          if (ca >= 3) n = writeFollowMove(encodeMove3(a, a, a), pass, leadSuit, isTrump, outBuf, n, cap);
          if (ca >= 2) {
            for (let j = i + 1; j < bLen && n < cap; j++) {
              const b = bucket[j];
              if (handCounts[b] >= 1) n = writeFollowMove(encodeMove3(a, a, b), pass, leadSuit, isTrump, outBuf, n, cap);
            }
          }
          for (let j = i + 1; j < bLen && n < cap; j++) {
            const b = bucket[j];
            const cb = handCounts[b];
            if (cb === 0) continue;
            if (cb >= 2) n = writeFollowMove(encodeMove3(a, b, b), pass, leadSuit, isTrump, outBuf, n, cap);
            for (let k = j + 1; k < bLen && n < cap; k++) {
              const c = bucket[k];
              if (handCounts[c] >= 1) n = writeFollowMove(encodeMove3(a, b, c), pass, leadSuit, isTrump, outBuf, n, cap);
            }
          }
        }
      }
    } else if (needOther === 1) {
      for (let a = 0; a < 54 && n < cap; a++) {
        if (effSuit[a] === leadSuit || handCounts[a] === 0) continue;
        const code = need === 1 ? encodeMove1(a) : (need === 2 ? encodeMove2(fixed0, a) : encodeMove3(fixed0, fixed1, a));
        n = writeFollowMove(code, pass, leadSuit, isTrump, outBuf, n, cap);
      }
    } else if (needOther === 2) {
      for (let a = 0; a < 54 && n < cap; a++) {
        if (effSuit[a] === leadSuit) continue;
        const ca = handCounts[a];
        if (ca === 0) continue;
        if (ca >= 2) {
          const code = need === 2 ? encodeMove2(a, a) : encodeMove3(fixed0, a, a);
          n = writeFollowMove(code, pass, leadSuit, isTrump, outBuf, n, cap);
        }
        for (let b = a + 1; b < 54 && n < cap; b++) {
          if (effSuit[b] === leadSuit || handCounts[b] === 0) continue;
          const code = need === 2 ? encodeMove2(a, b) : encodeMove3(fixed0, a, b);
          n = writeFollowMove(code, pass, leadSuit, isTrump, outBuf, n, cap);
        }
      }
    } else {
      // needOther === 3 (reqMatch === 0, need === 3)
      for (let a = 0; a < 54 && n < cap; a++) {
        if (effSuit[a] === leadSuit) continue;
        const ca = handCounts[a];
        if (ca === 0) continue;
        if (ca >= 3) n = writeFollowMove(encodeMove3(a, a, a), pass, leadSuit, isTrump, outBuf, n, cap);
        if (ca >= 2) {
          for (let b = a + 1; b < 54 && n < cap; b++) {
            if (effSuit[b] !== leadSuit && handCounts[b] >= 1) n = writeFollowMove(encodeMove3(a, a, b), pass, leadSuit, isTrump, outBuf, n, cap);
          }
        }
        for (let b = a + 1; b < 54 && n < cap; b++) {
          if (effSuit[b] === leadSuit) continue;
          const cb = handCounts[b];
          if (cb === 0) continue;
          if (cb >= 2) n = writeFollowMove(encodeMove3(a, b, b), pass, leadSuit, isTrump, outBuf, n, cap);
          for (let c = b + 1; c < 54 && n < cap; c++) {
            if (effSuit[c] !== leadSuit && handCounts[c] >= 1) n = writeFollowMove(encodeMove3(a, b, c), pass, leadSuit, isTrump, outBuf, n, cap);
          }
        }
      }
    }
  }
  return n;
}

// 零分配墩胜判定：严格对齐 settlement.js:35-82，返回 winnerSeat | (trickPoints << 2)
function resolveTrickWinner(m0, m1, m2, m3, leadSeat, meta) {
  const isTrump = meta.isTrump;
  const effSuit = meta.effSuit;
  const power = meta.power;

  const trickPts = movePoints(m0) + movePoints(m1) + movePoints(m2) + movePoints(m3);
  const lc0 = m0 & 63;
  const leadIsMain = isTrump[lc0];
  const leadSuit = effSuit[lc0];

  let winOffset = 0;
  let winIsMain = leadIsMain;
  let winType = classifyMove(m0, meta);
  let winPow = power[lc0];
  const lLen = (m0 >>> 18) & 3;
  if (lLen >= 2) { const p = power[(m0 >>> 6) & 63]; if (p > winPow) winPow = p; }
  if (lLen >= 3) { const p = power[(m0 >>> 12) & 63]; if (p > winPow) winPow = p; }

  for (let i = 1; i < 4; i++) {
    const m = i === 1 ? m1 : (i === 2 ? m2 : m3);
    const cType = classifyMove(m, meta);
    if (cType === 0) continue; // settlement.js:51: if (cType === 0) continue

    const c0 = m & 63;
    const cIsMain = isTrump[c0];
    const cSuit = effSuit[c0];
    const canCompete = (cIsMain === 1) || (winIsMain === 0 && cSuit === leadSuit);
    if (!canCompete) continue;

    let cPow = power[c0];
    const cLen = (m >>> 18) & 3;
    if (cLen >= 2) { const p = power[(m >>> 6) & 63]; if (p > cPow) cPow = p; }
    if (cLen >= 3) { const p = power[(m >>> 12) & 63]; if (p > cPow) cPow = p; }

    let wins = false;
    if (cIsMain === 1 && winIsMain === 0) {
      wins = true;
    } else if (cType > winType) {
      wins = true;
    } else if (cType === winType && cPow > winPow) {
      wins = true;
    }
    if (wins) {
      winOffset = i;
      winIsMain = cIsMain;
      winType = cType;
      winPow = cPow;
    }
  }
  return ((leadSeat + winOffset) & 3) | (trickPts << 2);
}

// 严格对齐 settlement.js:186-191 实际得分口径：抠底为 1× bottomScore（无对/三倍乘）
function computeBottomBonus(_lastTrickWinnerMoveCode, bottomCounts, winnerIsDefender, _meta) {
  if (!winnerIsDefender || !bottomCounts) return 0;
  let bonus = 0;
  for (let id = 0; id < 54; id++) {
    const cnt = bottomCounts[id];
    if (cnt > 0) bonus += CARD_POINTS[id] * cnt;
  }
  return bonus;
}

module.exports = {
  MOVE_TYPE,
  CARD_POINTS,
  encodeMove1,
  encodeMove2,
  encodeMove3,
  moveLen,
  moveC0,
  moveC1,
  moveC2,
  createKernelMeta,
  cardToId,
  cardsToCounts,
  cardsToMoveCode,
  moveCodeToCards,
  applyMoveInPlace,
  undoMoveInPlace,
  movePoints,
  classifyMove,
  generateLegalLeadMoves,
  isLegalFollowMove,
  generateLegalFollowMoves,
  resolveTrickWinner,
  computeBottomBonus
};
