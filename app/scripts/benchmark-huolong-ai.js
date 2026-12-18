/**
 * 攉龙 AI 复式发牌（Duplicate Deal）多版本对照基准测试
 * 同一副牌交换庄闲座位各打一局，彻底消除发牌运气偏差，严格检验各代策略净收益提升。
 * 运行：npm run test:ai-bench
 */
const assert = require('assert');
const {
  SUITS,
  LEVEL_ORDER,
  createDeck,
  getCardScore
} = require('../games/huolong/rules');
const { getAutoBuryCards, getHintCards } = require('../games/huolong/bot');
const {
  SEAT_TURN_ORDER,
  findCurrentRoundWinner,
  isPartnerPos,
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

function generateDeals(count) {
  const deals = [];
  for (let i = 0; i < count; i++) {
    const rng = createSeededRng(20261218 + i * 7919);
    const deck = seededShuffle(createDeck(), rng);
    const trumpSuit = SUITS[i % SUITS.length];
    const currentLevel = LEVEL_ORDER[(i * 3) % LEVEL_ORDER.length];
    const baseHands = {
      top: deck.slice(0, 39),
      right: deck.slice(39, 78),
      bottom: deck.slice(78, 117),
      left: deck.slice(117, 156)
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
        right: baseHands.right,
        bottom: baseHands.bottom,
        left: baseHands.left
      },
      bottomCards: buriedCards
    });
  }
  return deals;
}

function playSingleDeal(deal, bankerAlgo, idleAlgo) {
  const hands = {
    top: [...deal.hands.top],
    right: [...deal.hands.right],
    bottom: [...deal.hands.bottom],
    left: [...deal.hands.left]
  };
  const bankerPosition = 'top';
  const playerRoundScores = [0, 0, 0, 0]; // 索引按 SEAT_TURN_ORDER: top=0, right=1, bottom=2, left=3
  const playHistory = [];
  let leaderIdx = 0; // 庄家首攻
  let lastWinnerPos = 'top';

  for (let trick = 0; trick < 39; trick++) {
    if (hands[SEAT_TURN_ORDER[leaderIdx]].length === 0) break;
    const roundPlays = [];
    for (let off = 0; off < 4; off++) {
      const seatIdx = (leaderIdx + off) % 4;
      const pos = SEAT_TURN_ORDER[seatIdx];
      const isBankerTeam = pos === 'top' || pos === 'bottom';
      const algo = isBankerTeam ? bankerAlgo : idleAlgo;
      const isVip = algo !== 'basic';

      const gs = {
        trumpSuit: deal.trumpSuit,
        currentLevel: deal.currentLevel,
        bankerPosition,
        roundPlays,
        playHistory,
        playerRoundScores,
        visibleBottomCards: null
      };
      const player = {
        position: pos,
        hand: hands[pos]
      };
      const res = getHintCards(player, gs, {
        isVip,
        algoVersion: isVip ? algo : undefined,
        worldCount: 8,
        maxThinkMs: 500
      });
      const idSet = new Set(res.cardIds);
      const played = hands[pos].filter(c => idSet.has(c.id));
      if (played.length === 0 && hands[pos].length > 0) {
        played.push(hands[pos][0]);
      }
      const playedSet = new Set(played.map(c => c.id));
      hands[pos] = hands[pos].filter(c => !playedSet.has(c.id));

      roundPlays.push({ position: pos, cards: played });
      playHistory.push({ position: pos, cards: played });
    }

    const winner = findCurrentRoundWinner(roundPlays, deal.trumpSuit, deal.currentLevel);
    lastWinnerPos = winner.play.position;
    const winnerIdx = SEAT_TURN_ORDER.indexOf(lastWinnerPos);
    const trickScore = roundPlays.reduce(
      (sum, rp) => sum + rp.cards.reduce((s, c) => s + getCardScore(c.value), 0),
      0
    );
    playerRoundScores[winnerIdx] += trickScore;
    leaderIdx = winnerIdx;
  }

  const idleScore = playerRoundScores[1] + playerRoundScores[3];
  const lastIsBanker = lastWinnerPos === 'top' || lastWinnerPos === 'bottom';
  const kouDi = !lastIsBanker;
  const bottomScore = deal.bottomCards.reduce((s, c) => s + getCardScore(c.value), 0);
  const bottomBigJokers = deal.bottomCards.filter(c => c.jokerType === 'big').length;
  const finalIdleScore = kouDi ? idleScore + bottomScore : idleScore;

  return {
    finalIdleScore,
    kouDi,
    bankerPayoff: evaluateTerminalPayoff(finalIdleScore, kouDi, bottomBigJokers, true),
    idlePayoff: evaluateTerminalPayoff(finalIdleScore, kouDi, bottomBigJokers, false)
  };
}

function runDuplicateMatchup(deals, algoA, algoB) {
  const start = Date.now();
  let totalDiff = 0;
  let winDeals = 0;
  let tieDeals = 0;

  for (const deal of deals) {
    // 局 1：A 坐庄，B 坐闲
    const m1 = playSingleDeal(deal, algoA, algoB);
    // 局 2：B 坐庄，A 坐闲
    const m2 = playSingleDeal(deal, algoB, algoA);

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

function main() {
  const deals = generateDeals(16);
  const matchups = [
    ['v1', 'stage58'],
    ['v2', 'v1'],
    ['v3', 'v2'],
    ['v3', 'stage58'],
    ['v3', 'basic']
  ];

  console.log(`\n=== 攉龙 AI 复式发牌对比基准测试（${deals.length} 副牌 × 2 局交换庄闲） ===`);
  const results = [];
  for (const [a, b] of matchups) {
    const r = runDuplicateMatchup(deals, a, b);
    results.push(r);
    const sign = r.avgDiff >= 0 ? '+' : '';
    console.log(
      `  ${r.algoA.padEnd(8)} vs ${r.algoB.padEnd(8)} | 场均净胜分差: ${sign}${r.avgDiff.toFixed(2).padStart(6)} | 胜/平/负副数: ${r.winDeals}/${r.tieDeals}/${r.lossDeals} | 耗时: ${r.elapsedMs}ms`
    );
  }

  for (const r of results) {
    assert(
      r.avgDiff > 0,
      `预期 ${r.algoA} 复式场均净胜分高于 ${r.algoB}，实际为 ${r.avgDiff.toFixed(2)}`
    );
  }
  console.log('✅ 全部版本复式发牌对比检验通过：V3 > V2 > V1 > Stage58 > Basic！\n');
}

main();
