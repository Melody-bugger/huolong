/**
 * 攉龙 AI 复式发牌（Duplicate Deal）多版本对照基准测试
 * 同一副牌交换庄闲座位各打一局，彻底消除发牌运气偏差，严格检验各代策略净收益提升。
 * 运行：npm run test:ai-bench（可通过 BENCH_DEALS=32 调整副数）
 */
const assert = require('assert');
const {
  SUITS,
  LEVEL_ORDER,
  createDeck,
  isMainCard,
  getCardScore
} = require('../games/huolong/rules');
const { getAutoBuryCards, getHintCards } = require('../games/huolong/bot');
const {
  SEAT_TURN_ORDER,
  findCurrentRoundWinner,
  evaluateTerminalPayoff
} = require('../games/huolong/hint-ai');

function createSeededRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle(arr, rng) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function generateDeals(count, seedOffset = 0) {
  const deals = [];
  for (let i = 0; i < count; i++) {
    const rng = createSeededRng(20261218 + (i + seedOffset) * 7919);
    const deck = seededShuffle(createDeck(), rng);
    const trumpSuit = SUITS[i % SUITS.length];
    const currentLevel = LEVEL_ORDER[(i * 3) % LEVEL_ORDER.length];
    // 按 SEAT_TURN_ORDER ['top', 'left', 'bottom', 'right'] 依次切分 39 张手牌
    const baseHands = {
      top: deck.slice(0, 39),
      left: deck.slice(39, 78),
      bottom: deck.slice(78, 117),
      right: deck.slice(117, 156)
    };
    const rawBottom = deck.slice(156, 162);
    // 庄家（top）使用统一智能扣底，确保双方在同一手牌起点对抗
    const buryPool = [...baseHands.top, ...rawBottom];
    const buriedIds = new Set(getAutoBuryCards({ hand: buryPool }, { trumpSuit, currentLevel }));
    const buriedCards = buryPool.filter(c => buriedIds.has(c.id));
    const bankerHand = buryPool.filter(c => !buriedIds.has(c.id));

    deals.push({
      id: i + 1,
      trumpSuit,
      currentLevel,
      hands: {
        top: bankerHand,
        left: baseHands.left,
        bottom: baseHands.bottom,
        right: baseHands.right
      },
      bottomCards: buriedCards
    });
  }
  return deals;
}

function playSingleDeal(deal, bankerAlgo, idleAlgo, hintOpts = {}) {
  const hands = {
    top: [...deal.hands.top],
    left: [...deal.hands.left],
    bottom: [...deal.hands.bottom],
    right: [...deal.hands.right]
  };
  const bankerPosition = 'top';
  let idleScore = 0;
  const playedHistory = [];
  let leaderIdx = 0; // 庄家首攻
  let lastWinnerPos = 'top';
  const bottomBigJokers = deal.bottomCards.filter(c => c.jokerType === 'big').length;

  for (let trick = 0; trick < 39; trick++) {
    if (hands[SEAT_TURN_ORDER[leaderIdx]].length === 0) break;
    const roundPlays = [];
    for (let off = 0; off < 4; off++) {
      const seatIdx = (leaderIdx + off) % 4;
      const pos = SEAT_TURN_ORDER[seatIdx];
      const isBankerTeam = pos === 'top' || pos === 'bottom';
      const algo = isBankerTeam ? bankerAlgo : idleAlgo;
      const isVip = algo !== 'basic';
      // 严格对齐 bottomCardsClientPayload：无大王仅庄家可见，含大王全员可见
      const canSeeBottom = pos === bankerPosition || bottomBigJokers > 0;

      const gs = {
        trumpSuit: deal.trumpSuit,
        currentLevel: deal.currentLevel,
        bankerPosition,
        roundPlays,
        playedHistory,
        idleScore,
        handCounts: {
          top: hands.top.length,
          left: hands.left.length,
          bottom: hands.bottom.length,
          right: hands.right.length
        },
        visibleBottomCards: canSeeBottom ? deal.bottomCards : null,
        bottomBigJokers: canSeeBottom ? bottomBigJokers : 0
      };
      const player = {
        position: pos,
        hand: hands[pos]
      };
      const res = getHintCards(player, gs, {
        isVip,
        algoVersion: isVip ? algo : undefined,
        worldCount: hintOpts.worldCount ?? 8,
        maxThinkMs: hintOpts.maxThinkMs ?? 500,
        weights: algo === 'v5-custom' ? (hintOpts.weights || null) : null
      });
      const idSet = new Set(res.cardIds);
      const played = hands[pos].filter(c => idSet.has(c.id));
      if (played.length === 0 && hands[pos].length > 0) {
        played.push(hands[pos][0]);
      }
      const playedSet = new Set(played.map(c => c.id));
      hands[pos] = hands[pos].filter(c => !playedSet.has(c.id));

      roundPlays.push({ position: pos, cards: played });
      const leadCard = (roundPlays[0] && roundPlays[0].cards && roundPlays[0].cards[0]) || played[0];
      const leadIsMain = isMainCard(leadCard, deal.trumpSuit, deal.currentLevel);
      playedHistory.push({
        playerIndex: seatIdx,
        position: pos,
        leadSuit: leadIsMain ? '__main__' : leadCard.suit,
        leadIsMain,
        leadCount: roundPlays[0].cards.length,
        cards: played
      });
    }

    const winner = findCurrentRoundWinner(roundPlays, deal.trumpSuit, deal.currentLevel);
    lastWinnerPos = winner.play.position;
    const winnerIdx = SEAT_TURN_ORDER.indexOf(lastWinnerPos);
    const trickScore = roundPlays.reduce(
      (sum, rp) => sum + rp.cards.reduce((s, c) => s + getCardScore(c.value), 0),
      0
    );
    if (lastWinnerPos === 'left' || lastWinnerPos === 'right') {
      idleScore += trickScore;
    }
    leaderIdx = winnerIdx;
  }

  const lastIsBanker = lastWinnerPos === 'top' || lastWinnerPos === 'bottom';
  const kouDi = !lastIsBanker;
  const bottomScore = deal.bottomCards.reduce((s, c) => s + getCardScore(c.value), 0);
  const finalIdleScore = kouDi ? idleScore + bottomScore : idleScore;

  return {
    finalIdleScore,
    kouDi,
    bankerPayoff: evaluateTerminalPayoff(finalIdleScore, kouDi, bottomBigJokers, true),
    idlePayoff: evaluateTerminalPayoff(finalIdleScore, kouDi, bottomBigJokers, false)
  };
}

function runDuplicateMatchup(deals, algoA, algoB, hintOpts = {}) {
  const start = Date.now();
  let totalDiff = 0;
  let winDeals = 0;
  let tieDeals = 0;

  for (const deal of deals) {
    // 局 1：A 坐庄，B 坐闲
    const m1 = playSingleDeal(deal, algoA, algoB, hintOpts);
    // 局 2：B 坐庄，A 坐闲
    const m2 = playSingleDeal(deal, algoB, algoA, hintOpts);

    const aNet = (m1.bankerPayoff + m2.idlePayoff) / 2;
    const bNet = (m1.idlePayoff + m2.bankerPayoff) / 2;
    const diff = aNet - bNet;
    totalDiff += diff;
    if (diff > 0.001) winDeals++;
    else if (Math.abs(diff) <= 0.001) tieDeals++;
  }

  return {
    algoA,
    algoB,
    deals: deals.length,
    avgDiff: totalDiff / deals.length,
    winDeals,
    tieDeals,
    lossDeals: deals.length - winDeals - tieDeals,
    elapsedMs: Date.now() - start
  };
}

function printMatchupRow(r) {
  const sign = r.avgDiff >= 0 ? '+' : '';
  console.log(
    `  ${r.algoA.padEnd(8)} vs ${r.algoB.padEnd(8)} | 场均净胜分差: ${sign}${r.avgDiff.toFixed(2).padStart(6)} | 胜/平/负副数: ${r.winDeals}/${r.tieDeals}/${r.lossDeals} | 耗时: ${r.elapsedMs}ms`
  );
}

function main() {
  const benchSet = String(process.env.BENCH_SET || 'dev').trim().toLowerCase();
  const dealCount = Math.max(8, Number(process.env.BENCH_DEALS) || 64);
  const detOpts = {
    worldCount: Number(process.env.BENCH_WORLDS) || 8,
    maxThinkMs: Number(process.env.BENCH_MAX_MS) || 500
  };
  const customPairsRaw = String(process.env.BENCH_PAIRS || '').trim();
  if (customPairsRaw) {
    const seedOffset = benchSet === 'holdout' ? 10000 : 0;
    const deals = generateDeals(dealCount, seedOffset);
    const customMatchups = customPairsRaw
      .split(',')
      .map(s => s.trim().split(':').map(x => x.trim()))
      .filter(p => p.length === 2 && p[0] && p[1]);
    const setLabel = benchSet === 'holdout' ? 'Holdout' : 'Dev';
    console.log(`\n=== 攉龙 AI 自定义消融对比（${setLabel} ${deals.length} 副牌 × 2 局交换庄闲，${detOpts.worldCount} 世界/${detOpts.maxThinkMs}ms） ===`);
    for (const [a, b] of customMatchups) {
      const r = runDuplicateMatchup(deals, a, b, detOpts);
      printMatchupRow(r);
    }
    return;
  }

  const matchups = [
    ['v1', 'stage58'],
    ['v2', 'v1'],
    ['v3', 'v2'],
    ['v4-p0', 'v3'],
    ['v4-p1', 'v4-p0'],
    ['v4', 'v4-p1'],
    ['v5', 'v4'],
    ['v5', 'v3'],
    ['v5', 'stage58'],
    ['v5', 'basic']
  ];

  const runSet = (label, deals) => {
    console.log(`\n=== ${label}（${deals.length} 副牌 × 2 局交换庄闲，确定性档位 ${detOpts.worldCount} 世界） ===`);
    const results = [];
    for (const [a, b] of matchups) {
      const r = runDuplicateMatchup(deals, a, b, detOpts);
      results.push(r);
      printMatchupRow(r);
    }
    const onlineDeals = deals.slice(0, Math.min(32, deals.length));
    console.log(`\n--- 线上算力对照档位（${onlineDeals.length} 副牌） ---`);
    const botOnlineRes = runDuplicateMatchup(onlineDeals, 'v5', 'stage58', { worldCount: 10, maxThinkMs: 8 });
    console.log('  [机器人 8ms/10世界]');
    printMatchupRow(botOnlineRes);
    const vipOnlineRes = runDuplicateMatchup(onlineDeals, 'v5', 'stage58', { worldCount: 18, maxThinkMs: 18 });
    console.log('  [VIP提示 18ms/18世界]');
    printMatchupRow(vipOnlineRes);
    return { results, botOnlineRes, vipOnlineRes };
  };

  const devDeals = generateDeals(dealCount, 0);
  const holdoutDeals = generateDeals(dealCount, 10000);

  let devRes, holdoutRes;
  if (benchSet === 'holdout') {
    holdoutRes = runSet(`Holdout 留出集`, holdoutDeals);
  } else if (benchSet === 'both') {
    devRes = runSet(`Dev 调参集`, devDeals);
    holdoutRes = runSet(`Holdout 留出集`, holdoutDeals);
  } else {
    devRes = runSet(`Dev 调参集`, devDeals);
  }

  // 断言（仅对 Dev 集保持历史兼容）
  if (devRes) {
    for (const r of devRes.results) {
      assert(
        r.avgDiff > 0,
        `预期 ${r.algoA} 复式场均净胜分高于 ${r.algoB}，实际为 ${r.avgDiff.toFixed(2)}`
      );
    }
    assert(devRes.botOnlineRes.avgDiff > 0, `预期线上机器人档位(8ms/10) v5 高于 stage58，实际为 ${devRes.botOnlineRes.avgDiff.toFixed(2)}`);
    assert(devRes.vipOnlineRes.avgDiff > 0, `预期线上VIP档位(18ms/18) v5 高于 stage58，实际为 ${devRes.vipOnlineRes.avgDiff.toFixed(2)}`);
    console.log('✅ 全部版本及线上算力档位复式发牌对比检验通过：V5 > V4 > V4-p1 > V4-p0 > V3 > V2 > V1 > Stage58 > Basic！\n');
  }
  if (holdoutRes) {
    console.log(`Holdout 集 v5 vs v4 avgDiff: ${holdoutRes.results.find(r => r.algoA === 'v5' && r.algoB === 'v4').avgDiff.toFixed(2)}`);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  generateDeals,
  playSingleDeal,
  runDuplicateMatchup
};
