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
    const bottomBigJokers = buriedCards.filter(c => c.jokerType === 'big').length;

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
      bottomCards: buriedCards,
      bottomBigJokers  // 暴露底牌大王数供 benchmark 统计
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
  const bottomBigJokers = deal.bottomBigJokers ?? deal.bottomCards.filter(c => c.jokerType === 'big').length;

  // V5-B 象限可达性统计：逐决策累计（非众数）
  const quadrantDecisionCounts = { blowout: 0, specialGiveUp: 0, q1: 0, q2: 0, q3: 0 };
  // V5-B blowout 阵营×墩数段拆分
  const blowoutStats = {
    banker: { early: 0, mid: 0, late: 0 },
    idle: { early: 0, mid: 0, late: 0 }
  };
  // V5-B 末盘5墩象限统计
  const last5DuelQuadrants = [];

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
      // V5-B: 逐决策累计象限频次
      if (res.analysis && res.analysis.quadrantLabel) {
        const qlabel = res.analysis.quadrantLabel;
        if (quadrantDecisionCounts[qlabel] !== undefined) {
          quadrantDecisionCounts[qlabel]++;
        }
        // blowout 阵营×墩数段拆分
        if (qlabel === 'blowout') {
          const tricksLeft = hands[pos].length;
          const segment = tricksLeft >= 26 ? 'early' : (tricksLeft >= 13 ? 'mid' : 'late');
          if (isBankerTeam) {
            blowoutStats.banker[segment]++;
          } else {
            blowoutStats.idle[segment]++;
          }
        }
        // 末盘最后5墩记录
        if (hands[pos].length <= 5) {
          last5DuelQuadrants.push(qlabel);
        }
      }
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
    idlePayoff: evaluateTerminalPayoff(finalIdleScore, kouDi, bottomBigJokers, false),
    // V5-B 象限可达性统计
    quadrantDecisionCounts,
    blowoutStats,
    last5DuelQuadrants
  };
}

function runDuplicateMatchup(deals, algoA, algoB, hintOpts = {}) {
  const start = Date.now();
  let totalDiff = 0;
  let winDeals = 0;
  let tieDeals = 0;
  const diffs = [];
  // 子人群统计
  let bankerKeepBottom = 0, bankerTotal = 0;
  let idleKouDi = 0, idleTotal = 0;
  let break120 = 0, break120Total = 0;
  let bigJokerDiffSum = 0, bigJokerCount = 0;
  // V5-B 多标签非平局归因 + 末盘5墩分桶
  const multiLabelStats = {};
  const last5Stats = {};
  // V5-B 象限可达性频次表（全局聚合）
  const globalQuadrantFreq = { blowout: 0, specialGiveUp: 0, q1: 0, q2: 0, q3: 0 };
  const globalBlowoutStats = {
    banker: { early: 0, mid: 0, late: 0 },
    idle: { early: 0, mid: 0, late: 0 }
  };
  let dealsWithQuadrant = { blowout: 0, specialGiveUp: 0, q1: 0, q2: 0, q3: 0 };

  for (const deal of deals) {
    // 局 1：A 坐庄，B 坐闲
    const m1 = playSingleDeal(deal, algoA, algoB, hintOpts);
    // 局 2：B 坐庄，A 坐闲
    const m2 = playSingleDeal(deal, algoB, algoA, hintOpts);

    const aNet = (m1.bankerPayoff + m2.idlePayoff) / 2;
    const bNet = (m1.idlePayoff + m2.bankerPayoff) / 2;
    const diff = aNet - bNet;
    totalDiff += diff;
    diffs.push(diff);
    if (diff > 0.001) winDeals++;
    else if (Math.abs(diff) <= 0.001) tieDeals++;

    // 子人群统计（基于局1庄家视角）
    bankerTotal++;
    if (!m1.kouDi) bankerKeepBottom++;
    idleTotal++;
    if (m1.kouDi) idleKouDi++;
    break120Total++;
    if (m1.finalIdleScore >= 120) break120++;
    if (deal.bottomBigJokers > 0) {
      bigJokerDiffSum += diff;
      bigJokerCount++;
    }

    // V5-B 全局象限可达性频次表累加
    for (const [qlabel, count] of Object.entries(m1.quadrantDecisionCounts)) {
      if (count > 0 && globalQuadrantFreq[qlabel] !== undefined) {
        globalQuadrantFreq[qlabel] += count;
        dealsWithQuadrant[qlabel]++;
      }
    }
    // blowout 阵营×墩数段累加
    for (const side of ['banker', 'idle']) {
      for (const seg of ['early', 'mid', 'late']) {
        globalBlowoutStats[side][seg] += m1.blowoutStats[side][seg];
      }
    }

    // V5-B 多标签非平局归因：对每个象限X统计「含≥1次象限X的非平局副」
    if (Math.abs(diff) > 0.001) { // 非平局
      for (const [qlabel, count] of Object.entries(m1.quadrantDecisionCounts)) {
        if (count > 0) {
          if (!multiLabelStats[qlabel]) {
            multiLabelStats[qlabel] = { diffs: [], winDeals: 0, lossDeals: 0 };
          }
          multiLabelStats[qlabel].diffs.push(diff);
          if (diff > 0) multiLabelStats[qlabel].winDeals++;
          else multiLabelStats[qlabel].lossDeals++;
        }
      }
      // 末盘5墩象限分桶
      if (m1.last5DuelQuadrants && m1.last5DuelQuadrants.length > 0) {
        const last5Quadrants = [...new Set(m1.last5DuelQuadrants)]; // 去重
        for (const qlabel of last5Quadrants) {
          if (!last5Stats[qlabel]) {
            last5Stats[qlabel] = { diffs: [], winDeals: 0, lossDeals: 0 };
          }
          last5Stats[qlabel].diffs.push(diff);
          if (diff > 0) last5Stats[qlabel].winDeals++;
          else last5Stats[qlabel].lossDeals++;
        }
      }
    }
  }

  const n = deals.length;
  const avgDiff = totalDiff / n;
  // SE / t-stat
  const mean = avgDiff;
  const variance = diffs.reduce((s, d) => s + (d - mean) ** 2, 0) / Math.max(1, n - 1);
  const std = Math.sqrt(variance);
  const se = std / Math.sqrt(n);
  const tStat = se > 0 ? avgDiff / se : 0;

  // 符号检验 p 值（正态近似，排除 tie）
  const nNonTie = winDeals + (n - winDeals - tieDeals);
  const signPValue = nNonTie > 0 ? (() => {
    const k = winDeals;
    const mu = nNonTie / 2;
    const sigma = Math.sqrt(nNonTie) / 2;
    const z = sigma > 0 ? (k - mu) / sigma : 0;
    // 双侧 p 值近似
    return 2 * (1 - normalCDF(Math.abs(z)));
  })() : 1.0;

  // V5-B 稳健统计辅助函数
  function computeRobustStats(diffsArr) {
    if (diffsArr.length === 0) return null;
    const sorted = [...diffsArr].sort((a, b) => a - b);
    const n = sorted.length;
    const median = n % 2 === 1 ? sorted[Math.floor(n / 2)] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
    // 截尾均值（去最极端1-2副）
    const trimCount = Math.min(2, Math.floor(n * 0.05));
    const trimmed = sorted.slice(trimCount, n - trimCount);
    const trimmedMean = trimmed.length > 0 ? trimmed.reduce((s, d) => s + d, 0) / trimmed.length : median;
    const maxContribution = Math.max(Math.abs(sorted[0]), Math.abs(sorted[n - 1]));
    return { median, trimmedMean, maxContribution };
  }

  // V5-B 多标签非平局归因统计
  const multiLabelBuckets = {};
  for (const [qlabel, stats] of Object.entries(multiLabelStats)) {
    const qn = stats.diffs.length;
    if (qn === 0) continue;
    const qAvgDiff = stats.diffs.reduce((s, d) => s + d, 0) / qn;
    const qVariance = stats.diffs.reduce((s, d) => s + (d - qAvgDiff) ** 2, 0) / Math.max(1, qn - 1);
    const qStd = Math.sqrt(qVariance);
    const qSe = qStd / Math.sqrt(qn);
    const qTStat = qSe > 0 ? qAvgDiff / qSe : 0;
    const robust = computeRobustStats(stats.diffs);
    multiLabelBuckets[qlabel] = {
      avgDiff: qAvgDiff,
      deals: qn,
      winDeals: stats.winDeals,
      lossDeals: stats.lossDeals,
      se: qSe,
      tStat: qTStat,
      median: robust.median,
      trimmedMean: robust.trimmedMean,
      maxContribution: robust.maxContribution
    };
  }

  // V5-B 末盘5墩象限分桶统计
  const last5Buckets = {};
  for (const [qlabel, stats] of Object.entries(last5Stats)) {
    const qn = stats.diffs.length;
    if (qn === 0) continue;
    const qAvgDiff = stats.diffs.reduce((s, d) => s + d, 0) / qn;
    const qVariance = stats.diffs.reduce((s, d) => s + (d - qAvgDiff) ** 2, 0) / Math.max(1, qn - 1);
    const qStd = Math.sqrt(qVariance);
    const qSe = qStd / Math.sqrt(qn);
    const qTStat = qSe > 0 ? qAvgDiff / qSe : 0;
    const robust = computeRobustStats(stats.diffs);
    last5Buckets[qlabel] = {
      avgDiff: qAvgDiff,
      deals: qn,
      winDeals: stats.winDeals,
      lossDeals: stats.lossDeals,
      se: qSe,
      tStat: qTStat,
      median: robust.median,
      trimmedMean: robust.trimmedMean,
      maxContribution: robust.maxContribution
    };
  }

  return {
    algoA,
    algoB,
    deals: n,
    avgDiff,
    winDeals,
    tieDeals,
    lossDeals: n - winDeals - tieDeals,
    elapsedMs: Date.now() - start,
    // 新增统计指标
    std,
    se,
    tStat,
    signPValue,
    bankerKeepBottomRate: bankerTotal > 0 ? bankerKeepBottom / bankerTotal : 0,
    idleKouDiRate: idleTotal > 0 ? idleKouDi / idleTotal : 0,
    break120Rate: break120Total > 0 ? break120 / break120Total : 0,
    bigJokerAvgDiff: bigJokerCount > 0 ? bigJokerDiffSum / bigJokerCount : null,
    bigJokerCount,
    // V5-B 新统计指标
    median: computeRobustStats(diffs)?.median ?? null,
    trimmedMean: computeRobustStats(diffs)?.trimmedMean ?? null,
    maxContribution: computeRobustStats(diffs)?.maxContribution ?? null,
    multiLabelBuckets,  // 多标签非平局归因
    last5Buckets,       // 末盘5墩象限分桶
    globalQuadrantFreq, // 全局象限可达性频次表
    globalBlowoutStats, // blowout 阵营×墩数段拆分
    dealsWithQuadrant   // 含≥1次该象限的副数
  };
}

// 标准正态分布 CDF 近似
function normalCDF(x) {
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429;
  const p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x) / Math.sqrt(2);
  const t = 1.0 / (1.0 + p * x);
  const y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return 0.5 * (1.0 + sign * y);
}

function printMatchupRow(r) {
  const sign = r.avgDiff >= 0 ? '+' : '';
  const statsMode = process.env.BENCH_STATS === '1' || process.env.BENCH_PAIRS;
  let line = `  ${r.algoA.padEnd(8)} vs ${r.algoB.padEnd(8)} | 场均净胜分差: ${sign}${r.avgDiff.toFixed(2).padStart(6)} | 胜/平/负副数: ${r.winDeals}/${r.tieDeals}/${r.lossDeals} | 耗时: ${r.elapsedMs}ms`;
  if (statsMode && r.se !== undefined) {
    line += `\n    SE=${r.se.toFixed(3)} t=${r.tStat.toFixed(2)} 符号检验p=${r.signPValue.toFixed(3)} 胜率=${((r.winDeals / Math.max(1, r.winDeals + r.lossDeals)) * 100).toFixed(1)}%`;
    line += `\n    稳健统计: 中位数=${r.median?.toFixed(2) ?? 'N/A'} 截尾均值=${r.trimmedMean?.toFixed(2) ?? 'N/A'} 单副最大贡献=${r.maxContribution?.toFixed(2) ?? 'N/A'}`;
    line += `\n    庄家保底率=${(r.bankerKeepBottomRate * 100).toFixed(1)}% 闲家抠底率=${(r.idleKouDiRate * 100).toFixed(1)}% 破120率=${(r.break120Rate * 100).toFixed(1)}%`;
    if (r.bigJokerAvgDiff !== null) {
      const bjSign = r.bigJokerAvgDiff >= 0 ? '+' : '';
      line += `\n    含大王底牌局(${r.bigJokerCount}副): ${bjSign}${r.bigJokerAvgDiff.toFixed(2)}`;
    }

    // V5-B 全局象限可达性频次表
    if (r.globalQuadrantFreq) {
      line += '\n    [象限可达性频次]';
      for (const [qlabel, count] of Object.entries(r.globalQuadrantFreq)) {
        if (count > 0) {
          line += `\n      ${qlabel}: ${count}次决策 (${r.dealsWithQuadrant?.[qlabel] ?? 0}副)`;
        }
      }
      // blowout 阵营×墩数段拆分
      if (r.globalBlowoutStats) {
        line += '\n    [blowout 阵营×墩数段]';
        for (const side of ['banker', 'idle']) {
          for (const seg of ['early', 'mid', 'late']) {
            const cnt = r.globalBlowoutStats[side][seg];
            if (cnt > 0) line += `\n      ${side}.${seg}: ${cnt}次`;
          }
        }
      }
    }

    // V5-B 多标签非平局归因
    if (r.multiLabelBuckets && Object.keys(r.multiLabelBuckets).length > 0) {
      line += '\n    [多标签非平局归因]';
      for (const [qlabel, qstats] of Object.entries(r.multiLabelBuckets)) {
        const qSign = qstats.avgDiff >= 0 ? '+' : '';
        line += `\n      ${qlabel}: avgDiff=${qSign}${qstats.avgDiff.toFixed(2)} (${qstats.deals}副) SE=${qstats.se.toFixed(3)} t=${qstats.tStat.toFixed(2)} 中位数=${qstats.median?.toFixed(2)} 截尾=${qstats.trimmedMean?.toFixed(2)} 最大=${qstats.maxContribution?.toFixed(2)} ${qstats.winDeals}/${qstats.lossDeals}`;
      }
    }

    // V5-B 末盘5墩象限分桶
    if (r.last5Buckets && Object.keys(r.last5Buckets).length > 0) {
      line += '\n    [末盘5墩象限分桶]';
      for (const [qlabel, qstats] of Object.entries(r.last5Buckets)) {
        const qSign = qstats.avgDiff >= 0 ? '+' : '';
        line += `\n      ${qlabel}: avgDiff=${qSign}${qstats.avgDiff.toFixed(2)} (${qstats.deals}副) SE=${qstats.se.toFixed(3)} t=${qstats.tStat.toFixed(2)} ${qstats.winDeals}/${qstats.lossDeals}`;
      }
    }
  }
  console.log(line);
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
