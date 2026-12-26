/**
 * 攉龙 AI 复式发牌（Duplicate Deal）多版本对照基准测试
 * 同一副牌交换庄闲座位各打一局，彻底消除发牌运气偏差，严格检验各代策略净收益提升。
 * 运行：npm run test:ai-bench（可通过 BENCH_DEALS=32 调整副数，或传 --fast / --pairs 等复式参数）
 * 决策级归因：BENCH_LOCKSTEP=1 BENCH_STATS=1 BENCH_PAIRS=v5-b:v5（确定性 lockstep 首个分歧点）
 */
const assert = require('assert');
const os = require('os');
const {
  ALGO_REGISTRY,
  DEFAULT_AI_FLAGS
} = require('../games/huolong/hint-ai');
const {
  VALID_QUADRANT_LABELS,
  BUCKET_LABEL_ORDER,
  BIG_LOSS_THRESHOLD,
  EXTREME_LOSS_THRESHOLD,
  VALID_BID_ACTIONS,
  SEAT_TURN_ORDER,
  ALL_OFF_AI_FLAGS,
  buildProductionEvalFlags,
  validateAndSortPairResults,
  assertFiniteP99,
  derivePairSeed,
  buildDealFromDeck,
  generateDeals,
  generateDuplexDeal,
  getDealBottomBigJokers,
  createEmptyQuadrantCounts,
  createEmptyBlowoutStats,
  createEmptyNearMiss,
  createDealState,
  callAlgoHint,
  selectPlayedCards,
  finalizeDeal,
  playSingleDeal,
  playLockstepComparison,
  shouldApplyBidResult,
  buildAlignedDecisionGs,
  applyDuplexPlay,
  playDuplexLeg,
  quantileSorted,
  fmtNumber,
  computePairedTStat,
  computeTimingStats,
  createTelemetry,
  mergeTelemetry,
  summarizeTelemetry,
  runWorkerChunk,
  runSingleDuplexRun
} = require('./benchmark-sim');

function normalCDF(x) {
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429;
  const p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x) / Math.sqrt(2);
  const t = 1.0 / (1.0 + p * x);
  const y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return 0.5 * (1.0 + sign * y);
}

function computeSignTestP(winCount, nonTieCount) {
  if (nonTieCount <= 0) return 1.0;
  const mu = nonTieCount / 2;
  const sigma = Math.sqrt(nonTieCount) / 2;
  const z = sigma > 0 ? (winCount - mu) / sigma : 0;
  return 2 * (1 - normalCDF(Math.abs(z)));
}

function computeDiffsSummary(values) {
  const n = values.length;
  if (n === 0) {
    return {
      n: 0,
      avgDiff: null,
      std: null,
      se: null,
      tStat: null,
      median: null,
      trimmedMean: null,
      maxContribution: null,
      p5: null,
      p95: null,
      bigLossCount: 0,
      bigLossRate: 0,
      extremeLossCount: 0
    };
  }
  const avgDiff = values.reduce((s, d) => s + d, 0) / n;
  const variance = values.reduce((s, d) => s + (d - avgDiff) ** 2, 0) / Math.max(1, n - 1);
  const std = Math.sqrt(variance);
  const se = std / Math.sqrt(n);
  const tStat = se > 0 ? avgDiff / se : 0;
  const sorted = [...values].sort((a, b) => a - b);
  const median = n % 2 === 1 ? sorted[Math.floor(n / 2)] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const trimCount = Math.floor(n * 0.05);
  const trimmed = trimCount > 0 && n - trimCount * 2 > 0 ? sorted.slice(trimCount, n - trimCount) : sorted;
  const trimmedMean = trimmed.reduce((s, d) => s + d, 0) / trimmed.length;
  const maxContribution = Math.max(Math.abs(sorted[0]), Math.abs(sorted[n - 1]));
  const p5 = quantileSorted(sorted, 0.05);
  const p95 = quantileSorted(sorted, 0.95);
  const bigLossCount = values.filter(d => d <= BIG_LOSS_THRESHOLD).length;
  const extremeLossCount = values.filter(d => d <= EXTREME_LOSS_THRESHOLD).length;
  return {
    n,
    avgDiff,
    std,
    se,
    tStat,
    median,
    trimmedMean,
    maxContribution,
    p5,
    p95,
    bigLossCount,
    bigLossRate: bigLossCount / n,
    extremeLossCount
  };
}

function accumulateLegDiagnostics(acc, leg, dealLabels) {
  for (const qlabel of VALID_QUADRANT_LABELS) {
    const count = leg.quadrantDecisionCounts[qlabel] || 0;
    if (count > 0) {
      acc.globalQuadrantFreq[qlabel] += count;
      dealLabels.add(qlabel);
    }
  }
  for (const side of ['banker', 'idle']) {
    for (const seg of ['early', 'mid', 'late']) {
      acc.globalBlowoutStats[side][seg] += leg.blowoutStats[side][seg];
    }
  }
  acc.blowoutNearMiss.idleBankerZeroAndNoHandScore += leg.blowoutNearMiss.idleBankerZeroAndNoHandScore;
  acc.blowoutNearMiss.bankerIdleZeroLate += leg.blowoutNearMiss.bankerIdleZeroLate;
}

function buildDiagnosticsAccumulator() {
  return {
    globalQuadrantFreq: createEmptyQuadrantCounts(),
    globalBlowoutStats: createEmptyBlowoutStats(),
    dealsWithQuadrant: createEmptyQuadrantCounts(),
    blowoutNearMiss: createEmptyNearMiss()
  };
}

function finalizeCommonMatchupResult(params) {
  const { algoA, algoB, deals, diffs, winDeals, tieDeals, start, subStats, diag, lockstep } = params;
  const n = deals;
  const summary = computeDiffsSummary(diffs);
  const lossDeals = n - winDeals - tieDeals;
  return {
    algoA,
    algoB,
    deals: n,
    avgDiff: summary.avgDiff,
    winDeals,
    tieDeals,
    lossDeals,
    elapsedMs: Date.now() - start,
    std: summary.std,
    se: summary.se,
    tStat: summary.tStat,
    signPValue: computeSignTestP(winDeals, winDeals + lossDeals),
    bankerKeepBottomRate: subStats.bankerTotal > 0 ? subStats.bankerKeepBottom / subStats.bankerTotal : 0,
    idleKouDiRate: subStats.idleTotal > 0 ? subStats.idleKouDi / subStats.idleTotal : 0,
    break120Rate: subStats.break120Total > 0 ? subStats.break120 / subStats.break120Total : 0,
    bigJokerAvgDiff: subStats.bigJokerCount > 0 ? subStats.bigJokerDiffSum / subStats.bigJokerCount : null,
    bigJokerCount: subStats.bigJokerCount,
    median: summary.median,
    trimmedMean: summary.trimmedMean,
    maxContribution: summary.maxContribution,
    p5: summary.p5,
    p95: summary.p95,
    bigLossDeals: summary.bigLossCount,
    bigLossRate: summary.bigLossRate,
    extremeLossCount: summary.extremeLossCount,
    diffs,
    globalQuadrantFreq: diag.globalQuadrantFreq,
    globalBlowoutStats: diag.globalBlowoutStats,
    dealsWithQuadrant: diag.dealsWithQuadrant,
    blowoutNearMiss: diag.blowoutNearMiss,
    lockstep
  };
}

function runDuplicateMatchup(deals, algoA, algoB, hintOpts = {}) {
  const start = Date.now();
  let winDeals = 0;
  let tieDeals = 0;
  const diffs = [];
  const subStats = {
    bankerKeepBottom: 0, bankerTotal: 0,
    idleKouDi: 0, idleTotal: 0,
    break120: 0, break120Total: 0,
    bigJokerDiffSum: 0, bigJokerCount: 0
  };
  const diag = buildDiagnosticsAccumulator();

  for (const deal of deals) {
    const m1 = playSingleDeal(deal, algoA, algoB, hintOpts);
    const m2 = playSingleDeal(deal, algoB, algoA, hintOpts);

    const aNet = (m1.bankerPayoff + m2.idlePayoff) / 2;
    const bNet = (m1.idlePayoff + m2.bankerPayoff) / 2;
    const diff = aNet - bNet;
    diffs.push(diff);
    if (diff > 0.001) winDeals++;
    else if (Math.abs(diff) <= 0.001) tieDeals++;

    subStats.bankerTotal++;
    if (!m1.kouDi) subStats.bankerKeepBottom++;
    subStats.idleTotal++;
    if (m1.kouDi) subStats.idleKouDi++;
    subStats.break120Total++;
    if (m1.finalIdleScore >= 120) subStats.break120++;
    if (getDealBottomBigJokers(deal) > 0) {
      subStats.bigJokerDiffSum += diff;
      subStats.bigJokerCount++;
    }

    const dealLabels = new Set();
    accumulateLegDiagnostics(diag, m1, dealLabels);
    accumulateLegDiagnostics(diag, m2, dealLabels);
    for (const qlabel of dealLabels) diag.dealsWithQuadrant[qlabel]++;
  }

  return finalizeCommonMatchupResult({
    algoA,
    algoB,
    deals: deals.length,
    diffs,
    winDeals,
    tieDeals,
    start,
    subStats,
    diag,
    lockstep: null
  });
}

function runDuplicateMatchupLockstep(deals, algoA, algoB, hintOpts = {}) {
  const start = Date.now();
  const lockstepOpts = {
    ...hintOpts,
    worldCount: hintOpts.worldCount ?? 8,
    maxThinkMs: Number.MAX_SAFE_INTEGER
  };
  let winDeals = 0;
  let tieDeals = 0;
  const diffs = [];
  const subStats = {
    bankerKeepBottom: 0, bankerTotal: 0,
    idleKouDi: 0, idleTotal: 0,
    break120: 0, break120Total: 0,
    bigJokerDiffSum: 0, bigJokerCount: 0
  };
  const diag = buildDiagnosticsAccumulator();
  const bucketLegs = {};
  for (const label of BUCKET_LABEL_ORDER) bucketLegs[label] = [];
  let noDivergenceCount = 0;
  const bigLossCandidates = [];

  for (let idx = 0; idx < deals.length; idx++) {
    const deal = deals[idx];
    const legBanker = playLockstepComparison(deal, algoA, algoB, true, lockstepOpts);
    const legIdle = playLockstepComparison(deal, algoA, algoB, false, lockstepOpts);

    for (const leg of [legBanker, legIdle]) {
      if (leg.firstDivergence === null) {
        assert.strictEqual(
          Math.abs(leg.halfDiff) < 1e-9,
          true,
          `断言A失败：deal#${deal.id} 无分歧单向局 halfDiff=${leg.halfDiff} 必须为 0`
        );
      }
    }

    if (idx < 8) {
      const m1 = playSingleDeal(deal, algoA, algoB, lockstepOpts);
      const m2 = playSingleDeal(deal, algoB, algoA, lockstepOpts);
      const baseLine = playSingleDeal(deal, algoB, algoB, lockstepOpts);
      assert.strictEqual(
        legBanker.candPayoff,
        m1.bankerPayoff,
        `断言A失败：deal#${deal.id} 庄局 candPayoff 与 playSingleDeal 不一致`
      );
      assert.strictEqual(
        legBanker.basePayoff,
        baseLine.bankerPayoff,
        `断言A失败：deal#${deal.id} 庄局 basePayoff 与全基线 playSingleDeal 不一致`
      );
      assert.strictEqual(
        legIdle.candPayoff,
        m2.idlePayoff,
        `断言A失败：deal#${deal.id} 闲局 candPayoff 与 playSingleDeal 不一致`
      );
      assert.strictEqual(
        legIdle.basePayoff,
        baseLine.idlePayoff,
        `断言A失败：deal#${deal.id} 闲局 basePayoff 与全基线 playSingleDeal 不一致`
      );
      const legacyDiff = (m1.bankerPayoff + m2.idlePayoff) / 2 - (m1.idlePayoff + m2.bankerPayoff) / 2;
      assert.strictEqual(
        legBanker.halfDiff + legIdle.halfDiff,
        legacyDiff,
        `断言A失败：deal#${deal.id} lockstep 复式 diff 与历史基准不一致`
      );
    }

    const diff = legBanker.halfDiff + legIdle.halfDiff;
    diffs.push(diff);
    if (diff > 0.001) winDeals++;
    else if (Math.abs(diff) <= 0.001) tieDeals++;

    subStats.bankerTotal++;
    if (!legBanker.kouDi) subStats.bankerKeepBottom++;
    subStats.idleTotal++;
    if (legBanker.kouDi) subStats.idleKouDi++;
    subStats.break120Total++;
    if (legBanker.finalIdleScore >= 120) subStats.break120++;
    if (getDealBottomBigJokers(deal) > 0) {
      subStats.bigJokerDiffSum += diff;
      subStats.bigJokerCount++;
    }

    const dealLabels = new Set();
    for (const leg of [legBanker, legIdle]) {
      const fd = leg.firstDivergence;
      if (fd === null) {
        noDivergenceCount++;
      } else {
        const label = fd.quadrantLabel;
        bucketLegs[label].push({ halfDiff: leg.halfDiff });
        if (leg.halfDiff <= BIG_LOSS_THRESHOLD) {
          bigLossCandidates.push({
            dealId: deal.id,
            candidateIsBanker: leg.candidateIsBanker,
            pos: fd.pos,
            trick: fd.trick,
            quadrantLabel: label,
            idleScore: fd.idleScore,
            handLen: fd.handLen,
            tradeoff: fd.tradeoff,
            halfDiff: leg.halfDiff
          });
        }
      }
      accumulateLegDiagnostics(diag, leg.trace, dealLabels);
    }
    for (const qlabel of dealLabels) diag.dealsWithQuadrant[qlabel]++;
  }

  const lockstepBuckets = {};
  for (const label of BUCKET_LABEL_ORDER) {
    const legs = bucketLegs[label];
    if (legs.length === 0) continue;
    const allDiffs = legs.map(l => l.halfDiff);
    const nonTieDiffs = allDiffs.filter(d => Math.abs(d) > 1e-9);
    const summary = computeDiffsSummary(nonTieDiffs);
    const winLegs = nonTieDiffs.filter(d => d > 0).length;
    const lossLegs = nonTieDiffs.filter(d => d < 0).length;
    lockstepBuckets[label] = {
      label,
      n: allDiffs.length,
      nonTie: nonTieDiffs.length,
      ties: allDiffs.length - nonTieDiffs.length,
      avgDiff: summary.avgDiff,
      median: summary.median,
      trimmedMean: summary.trimmedMean,
      se: summary.se,
      tStat: summary.tStat,
      signPValue: computeSignTestP(winLegs, nonTieDiffs.length),
      winLegs,
      lossLegs,
      bigLossLegs: summary.bigLossCount,
      bigLossRate: summary.bigLossRate,
      extremeLossCount: summary.extremeLossCount,
      smallSample: nonTieDiffs.length < 30
    };
  }

  const bucketLegTotal = Object.values(lockstepBuckets).reduce((s, b) => s + b.n, 0);
  assert.strictEqual(
    noDivergenceCount + bucketLegTotal,
    deals.length * 2,
    `断言B失败：无分歧桶(${noDivergenceCount}) + 各桶(${bucketLegTotal}) !== 单向局总数(${deals.length * 2})`
  );

  if (algoA !== algoB && process.env.BENCH_ALLOW_IDENTICAL !== '1' && noDivergenceCount === deals.length * 2) {
    console.error('\x1b[31mERROR: Invalid comparison: candidate and baseline had 0 divergences across all deals\x1b[0m');
    throw new Error('Invalid comparison: candidate and baseline had 0 divergences across all deals');
  }

  bigLossCandidates.sort((a, b) => a.halfDiff - b.halfDiff);
  const bigLossTop5 = bigLossCandidates.slice(0, 5);

  return finalizeCommonMatchupResult({
    algoA,
    algoB,
    deals: deals.length,
    diffs,
    winDeals,
    tieDeals,
    start,
    subStats,
    diag,
    lockstep: {
      buckets: lockstepBuckets,
      noDivergenceCount,
      totalLegs: deals.length * 2,
      bigLossTop5
    }
  });
}

function appendStatsLines(line, r) {
  const winRate = (r.winDeals / Math.max(1, r.winDeals + r.lossDeals)) * 100;
  line += `\n    SE=${r.se.toFixed(3)} t=${r.tStat.toFixed(2)} 符号检验p=${r.signPValue.toFixed(3)} 胜率=${winRate.toFixed(1)}%`;
  line += `\n    稳健统计: 中位数=${fmtNumber(r.median)} 截尾均值=${fmtNumber(r.trimmedMean)} 单副最大贡献=${fmtNumber(r.maxContribution)} P5=${fmtNumber(r.p5)} P95=${fmtNumber(r.p95)} 大输局(<=${BIG_LOSS_THRESHOLD})=${r.bigLossDeals ?? 0}副(${((r.bigLossRate ?? 0) * 100).toFixed(1)}%) 极输局(<=${EXTREME_LOSS_THRESHOLD})=${r.extremeLossCount ?? 0}副`;
  line += `\n    庄家保底率=${(r.bankerKeepBottomRate * 100).toFixed(1)}% 闲家抠底率=${(r.idleKouDiRate * 100).toFixed(1)}% 破120率=${(r.break120Rate * 100).toFixed(1)}%`;
  if (r.bigJokerAvgDiff !== null) {
    const bjSign = r.bigJokerAvgDiff >= 0 ? '+' : '';
    line += `\n    含大王底牌局(${r.bigJokerCount}副): ${bjSign}${r.bigJokerAvgDiff.toFixed(2)}`;
  }

  if (r.globalQuadrantFreq) {
    line += '\n    [象限可达性频次]';
    for (const qlabel of VALID_QUADRANT_LABELS) {
      const count = r.globalQuadrantFreq[qlabel] ?? 0;
      line += `\n      ${qlabel}: ${count}次决策 (${r.dealsWithQuadrant?.[qlabel] ?? 0}副)`;
    }
    const blowoutCount = r.globalQuadrantFreq.blowout ?? 0;
    if (blowoutCount > 0 && r.globalBlowoutStats) {
      line += '\n    [blowout 阵营×墩数段]';
      for (const side of ['banker', 'idle']) {
        for (const seg of ['early', 'mid', 'late']) {
          const cnt = r.globalBlowoutStats[side][seg];
          if (cnt > 0) line += `\n      ${side}.${seg}: ${cnt}次`;
        }
      }
    }
    if (blowoutCount === 0) {
      const nm = r.blowoutNearMiss || createEmptyNearMiss();
      line += '\n    [blowout 零覆盖语义拆分]';
      line += '\n      结构判定: 结构可达（非死分支；已由 npm run test:quadrant 合成局可达性回归验证）';
      line += `\n      实战证据: 闲家侧近触发(bankerScore===0 且己方手分===0) 决策数=${nm.idleBankerZeroAndNoHandScore}；庄家侧近触发(idleScore===0 且 tricksLeft<=12) 决策数=${nm.bankerIdleZeroLate}`;
      line += '\n      覆盖判定: 结构可达·实战零覆盖（非结构不可达）';
    }
  }

  if (r.lockstep) {
    const ls = r.lockstep;
    line += `\n    [决策级首个分歧点互斥归因] (粒度=单向局 庄局+闲局；桶内效应统计基于非平局单向局；覆盖断言通过 ${ls.totalLegs} 局)`;
    line += `\n      无分歧桶: n=${ls.noDivergenceCount} (halfDiff 恒 0 断言通过)`;
    for (const label of BUCKET_LABEL_ORDER) {
      if (label === 'none' && !ls.buckets[label]) continue;
      const b = ls.buckets[label];
      if (!b) {
        line += `\n      ${label}: n=0 非平局=0 avgDiff=N/A 中位数=N/A 截尾=N/A SE=N/A t=N/A 符号检验p=N/A 胜/负=0/0 大输(<=${BIG_LOSS_THRESHOLD})=0(0.0%) 极输(<=${EXTREME_LOSS_THRESHOLD})=0 [样本不足(<30), 不可归因]`;
        continue;
      }
      const bSign = (b.avgDiff ?? 0) >= 0 ? '+' : '';
      let row = `\n      ${label}: n=${b.n} 非平局=${b.nonTie} avgDiff=${b.avgDiff === null ? 'N/A' : `${bSign}${b.avgDiff.toFixed(2)}`} 中位数=${fmtNumber(b.median)} 截尾=${fmtNumber(b.trimmedMean)} SE=${fmtNumber(b.se, 3)} t=${fmtNumber(b.tStat, 2)} 符号检验p=${b.signPValue.toFixed(3)} 胜/负=${b.winLegs}/${b.lossLegs} 大输(<=${BIG_LOSS_THRESHOLD})=${b.bigLossLegs}(${((b.bigLossRate ?? 0) * 100).toFixed(1)}%) 极输(<=${EXTREME_LOSS_THRESHOLD})=${b.extremeLossCount ?? 0}`;
      if (b.smallSample) row += ' [样本不足(<30), 不可归因]';
      line += row;
    }
    line += `\n    [大输局 Top-5 首个分歧点快照 (halfDiff <= ${BIG_LOSS_THRESHOLD})]`;
    if (ls.bigLossTop5.length === 0) {
      line += '\n      无';
    } else {
      ls.bigLossTop5.forEach((s, i) => {
        const t = s.tradeoff || {};
        line += `\n      ${i + 1}. deal#${s.dealId} ${s.candidateIsBanker ? '庄局' : '闲局'} pos=${s.pos} trick=${s.trick} 象限=${s.quadrantLabel} idleScore=${s.idleScore} handLen=${s.handLen} idleReach120Prob=${fmtNumber(t.idleReach120Prob)} keepBottomProb=${fmtNumber(t.keepBottomProb)} bottomValueFactor=${fmtNumber(t.bottomValueFactor)} halfDiff=${s.halfDiff.toFixed(2)}`;
      });
    }
  }
  return line;
}

function printMatchupRow(r) {
  const sign = r.avgDiff >= 0 ? '+' : '';
  const statsMode = process.env.BENCH_STATS === '1' || Boolean(process.env.BENCH_PAIRS) || process.env.BENCH_LOCKSTEP === '1';
  let line = `  ${r.algoA.padEnd(8)} vs ${r.algoB.padEnd(8)} | 场均净胜分差: ${sign}${r.avgDiff.toFixed(2).padStart(6)} | 胜/平/负副数: ${r.winDeals}/${r.tieDeals}/${r.lossDeals} | 耗时: ${r.elapsedMs}ms`;
  if (statsMode && r.se !== undefined) {
    line = appendStatsLines(line, r);
  }
  console.log(line);
}

function printCombinedStats(pairList, budgetLabel) {
  if (!pairList || pairList.length === 0) return;
  console.log(`\n=== 合并统计（${pairList[0].diffs.length} 副，${budgetLabel}） ===`);
  for (const p of pairList) {
    const s = computeDiffsSummary(p.diffs);
    const sign = (s.avgDiff ?? 0) >= 0 ? '+' : '';
    console.log(`  ${p.algoA} vs ${p.algoB} | 合并 ${s.n} 副 | avgDiff=${sign}${fmtNumber(s.avgDiff)} SE=${fmtNumber(s.se, 3)} t=${fmtNumber(s.tStat, 2)} 大输率(diff<=${BIG_LOSS_THRESHOLD})=${((s.bigLossRate ?? 0) * 100).toFixed(1)}%(${s.bigLossCount}副) diff<=${EXTREME_LOSS_THRESHOLD} 副数=${s.extremeLossCount}`);
  }
}

// =====================================================================
// Stage 90/98：实战上下文全字段对齐 + 复式镜像 + 配对 t 检验 + 消融开关 / --fast
// =====================================================================
const DUPLEX_VALID_ABLATIONS = ['tactics', 'pimc', 'bayesian', 'equiv_tt', 'bid', 'mid_pimc', 'legacy_lead', 'all'];
const ABLATION_MATRIX_BASE_FLAGS = {
  enableTactics: false,
  tacticsBottom: false,
  tacticsBid: false,
  tacticsLeadThrow: false,
  tacticsSmartLead: false,
  tacticsFollowRuff: false,
  tacticsThreshold: false,
  tacticsEndgameHeur: false,
  enableBid: false,
  enablePimc: false,
  enableBayesian: true,
  enableEquivTt: true,
  enableMidPimc: false,
  legacyLeadBonus: true
};
const ABLATION_MATRIX_CONFIGS = [
  { label: 'only_bottom', flags: { ...ABLATION_MATRIX_BASE_FLAGS, tacticsBottom: true } },
  { label: 'only_bid', flags: { ...ABLATION_MATRIX_BASE_FLAGS, tacticsBid: true, enableBid: true } },
  { label: 'only_endgame_heur', flags: { ...ABLATION_MATRIX_BASE_FLAGS, tacticsEndgameHeur: true } },
  { label: 'only_smart_lead', flags: { ...ABLATION_MATRIX_BASE_FLAGS, tacticsSmartLead: true } },
  { label: 'only_follow_ruff', flags: { ...ABLATION_MATRIX_BASE_FLAGS, tacticsFollowRuff: true } },
  { label: 'best_combo', flags: { ...ABLATION_MATRIX_BASE_FLAGS, tacticsBid: true, tacticsSmartLead: true, tacticsFollowRuff: true, tacticsEndgameHeur: true, enableBid: true } }
];
const ABLATION_EXTRA_PRESETS = [
  { label: 'follow_plus_smart_lead', flags: { ...ABLATION_MATRIX_BASE_FLAGS, tacticsFollowRuff: true, tacticsSmartLead: true } }
];
const ABLATION_MATRIX_BY_LABEL = new Map([...ABLATION_MATRIX_CONFIGS, ...ABLATION_EXTRA_PRESETS].map(entry => [entry.label, entry]));

function parseDuplexArgs(argv) {
  const cfg = {
    pairs: 200,
    seed: 20261224,
    ablation: [],
    newAlgo: 'v5',
    baseAlgo: 'v5',
    batch: 25,
    worlds: null,
    maxMs: null,
    workers: null,
    matrix: false,
    matrixLabels: null
  };
  const takeVal = (key, i, inlineVal) => {
    if (inlineVal !== undefined) return inlineVal;
    if (i + 1 >= argv.length) throw new Error(`参数 --${key} 缺少取值`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`无法识别的参数: ${arg}`);
    const eq = arg.indexOf('=');
    const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    const inlineVal = eq >= 0 ? arg.slice(eq + 1) : undefined;
    if (key === 'duplex') {
      if (inlineVal !== undefined) throw new Error('参数 --duplex 不接受取值');
      continue;
    }
    if (key === 'fast') {
      if (inlineVal !== undefined) throw new Error('参数 --fast 不接受取值');
      cfg.pairs = 50;
      cfg.seed = 20261224;
      continue;
    }
    if (key === 'pairs') {
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) throw new Error(`--pairs 必须为正整数，实际: ${raw}`);
      cfg.pairs = n;
      continue;
    }
    if (key === 'seed') {
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      const n = Number(raw);
      if (!Number.isInteger(n)) throw new Error(`--seed 必须为整数，实际: ${raw}`);
      cfg.seed = n;
      continue;
    }
    if (key === 'ablation') {
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      const list = String(raw).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      if (list.length === 0) throw new Error('--ablation 不能为空（支持 tactics / pimc / bayesian / equiv_tt / bid / mid_pimc / legacy_lead / all / matrix）');
      if (list.includes('matrix')) {
        cfg.matrix = true;
        cfg.matrixLabels = null;
        const rest = list.filter(f => f !== 'matrix');
        if (rest.length > 0) {
          for (const flag of rest) {
            if (!DUPLEX_VALID_ABLATIONS.includes(flag)) {
              throw new Error(`未知 --ablation 开关: ${flag}（仅支持 ${DUPLEX_VALID_ABLATIONS.join(' / ')} / matrix）`);
            }
          }
          cfg.ablation = rest;
        }
        continue;
      }
      if (list.every(flag => ABLATION_MATRIX_BY_LABEL.has(flag))) {
        cfg.matrix = true;
        cfg.matrixLabels = list;
        continue;
      }
      for (const flag of list) {
        if (!DUPLEX_VALID_ABLATIONS.includes(flag)) {
          throw new Error(`未知 --ablation 开关: ${flag}（仅支持 ${DUPLEX_VALID_ABLATIONS.join(' / ')} / matrix）`);
        }
      }
      cfg.ablation = list;
      continue;
    }
    if (key === 'new-algo' || key === 'base-algo') {
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      const v = String(raw).toLowerCase().trim();
      if (!Object.prototype.hasOwnProperty.call(ALGO_REGISTRY, v)) {
        throw new Error(`Unknown algoVersion: "${raw}". Valid: ${Object.keys(ALGO_REGISTRY).join(', ')}`);
      }
      if (key === 'new-algo') cfg.newAlgo = v;
      else cfg.baseAlgo = v;
      continue;
    }
    if (key === 'batch') {
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) throw new Error(`--batch 必须为正整数，实际: ${raw}`);
      cfg.batch = n;
      continue;
    }
    if (key === 'worlds' || key === 'max-ms') {
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`--${key} 必须为正数，实际: ${raw}`);
      if (key === 'worlds') cfg.worlds = n;
      else cfg.maxMs = n;
      continue;
    }
    if (key === 'workers') {
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) throw new Error(`--workers 必须为正整数，实际: ${raw}`);
      cfg.workers = n;
      continue;
    }
    throw new Error(`未知参数: --${key}`);
  }
  return cfg;
}

async function runDuplexMode(cfg) {
  if (cfg.pairs < 2) {
    throw new Error(`样本不足：复式配对 t 检验至少需要 2 副牌，实际 --pairs ${cfg.pairs}`);
  }
  const worlds = cfg.worlds ?? (Number(process.env.BENCH_WORLDS) || 8);
  const maxMs = cfg.maxMs ?? (Number(process.env.BENCH_MAX_MS) || 500);
  const hintOpts = { worldCount: worlds, maxThinkMs: maxMs };

  // 消融矩阵模式（顺序 await，避免多组并行互相污染计时）
  if (cfg.matrix) {
    const entries = Array.isArray(cfg.matrixLabels) && cfg.matrixLabels.length > 0
      ? cfg.matrixLabels.map(label => ABLATION_MATRIX_BY_LABEL.get(label))
      : ABLATION_MATRIX_CONFIGS;
    const matrixResults = [];
    for (const entry of entries) {
      const matrixCfg = { ...cfg, ablation: [], matrix: false, matrixLabels: null };
      matrixCfg.newFlags = { ...entry.flags };
      const label = entry.label;
      console.log(`\n--- 消融矩阵: ${label} ---`);
      const result = await runSingleDuplexRun(matrixCfg, hintOpts, label);
      matrixResults.push({ label, ...result });
    }
    console.log('\n=== 消融矩阵对照表 ===');
    console.log('配置'.padEnd(16) + 'pairs'.padStart(6) + 'd'.padStart(10) + 'sd'.padStart(10) + 'SE'.padStart(10) + 't'.padStart(10) + 'meanMs'.padStart(10) + 'p95Ms'.padStart(10) + 'p99Ms'.padStart(10) + 'wallSec'.padStart(10) + 'skipRate'.padStart(10) + 'timeoutRate'.padStart(12) + 'avgWorlds'.padStart(10) + 'ttHitRate'.padStart(10));
    for (const r of matrixResults) {
      const tStr = Number.isFinite(r.stats.t) ? fmtNumber(r.stats.t, 2) : (r.stats.t > 0 ? 'Inf' : '-Inf');
      const tel = r.telemetry;
      console.log(
        r.label.padEnd(16) +
        String(r.pairs).padStart(6) +
        fmtNumber(r.stats.mean, 4).padStart(10) +
        fmtNumber(r.stats.sd, 4).padStart(10) +
        fmtNumber(r.stats.se, 4).padStart(10) +
        tStr.padStart(10) +
        fmtNumber(r.timing.meanMs, 3).padStart(10) +
        fmtNumber(r.timing.p95Ms, 3).padStart(10) +
        fmtNumber(r.timing.p99Ms, 3).padStart(10) +
        fmtNumber(r.wallSec, 2).padStart(10) +
        fmtNumber(tel.skipRate, 4).padStart(10) +
        fmtNumber(tel.timeoutRate, 4).padStart(12) +
        fmtNumber(tel.avgWorlds, 3).padStart(10) +
        fmtNumber(tel.ttHitRate, 4).padStart(10)
      );
    }
    return matrixResults;
  }

  const ablationSet = new Set(cfg.ablation);
  if (ablationSet.size === 0) {
    // 未指定 --ablation：NewAI 使用 hint-ai 锁定的 DEFAULT_AI_FLAGS（与线上默认一致）
    cfg.newFlags = {
      enableTactics: DEFAULT_AI_FLAGS.tactics !== false,
      tacticsBottom: DEFAULT_AI_FLAGS.tacticsBottom !== false,
      tacticsBid: DEFAULT_AI_FLAGS.tacticsBid !== false,
      tacticsLeadThrow: DEFAULT_AI_FLAGS.tacticsLeadThrow !== false,
      tacticsSmartLead: DEFAULT_AI_FLAGS.tacticsSmartLead !== false,
      tacticsFollowRuff: DEFAULT_AI_FLAGS.tacticsFollowRuff !== false,
      tacticsThreshold: DEFAULT_AI_FLAGS.tacticsThreshold !== false,
      tacticsEndgameHeur: DEFAULT_AI_FLAGS.tacticsEndgameHeur !== false,
      enablePimc: DEFAULT_AI_FLAGS.endgamePimc !== false,
      enableBayesian: DEFAULT_AI_FLAGS.bayesian !== false,
      enableEquivTt: DEFAULT_AI_FLAGS.equivTt !== false,
      enableMidPimc: DEFAULT_AI_FLAGS.midPimc !== false,
      enableBid: DEFAULT_AI_FLAGS.bid !== false,
      legacyLeadBonus: true
    };
  } else {
    // 旧 --ablation 语义向后兼容：以全开为基准关闭指定项（支持 5 个战术子开关单独消融）
    const allOff = ablationSet.has('all');
    const tacticsOff = allOff || ablationSet.has('tactics');
    const legacyLeadOff = allOff || ablationSet.has('legacy_lead');
    cfg.newFlags = {
      enableTactics: !tacticsOff,
      tacticsBottom: !(tacticsOff || ablationSet.has('tactics_bottom')),
      tacticsBid: !(tacticsOff || ablationSet.has('tactics_bid')),
      tacticsLeadThrow: !(tacticsOff || ablationSet.has('tactics_lead_throw')),
      tacticsFollowRuff: !(tacticsOff || ablationSet.has('tactics_follow_ruff')),
      tacticsThreshold: !(tacticsOff || ablationSet.has('tactics_threshold')),
      enablePimc: !(allOff || ablationSet.has('pimc')),
      enableBayesian: !(allOff || ablationSet.has('bayesian')),
      enableEquivTt: !(allOff || ablationSet.has('equiv_tt')),
      enableMidPimc: !(allOff || ablationSet.has('mid_pimc')),
      enableBid: !(allOff || ablationSet.has('bid')),
      legacyLeadBonus: !legacyLeadOff
    };
  }

  return runSingleDuplexRun(cfg, hintOpts, null);
}

function resolveBenchWorkerCount(rawWorkers) {
  const defaultWorkers = Math.min(8, Math.max(1, os.cpus().length - 1));
  if (rawWorkers === undefined || rawWorkers === null || rawWorkers === '') return defaultWorkers;
  const n = Number(rawWorkers);
  if (!Number.isInteger(n) || n < 1 || n > 8) {
    throw new Error(`BENCH_WORKERS 必须为 1..8 的整数，实际: ${rawWorkers}`);
  }
  return n;
}

async function runAlignedMatchup(dealCount, masterSeed, algoA, algoB, newFlags, baseFlags, workerCount, hintOpts = {}) {
  const start = Date.now();
  const clampedWorkers = Math.min(8, Math.max(1, Number(workerCount) || 1));
  const telemetry = createTelemetry();
  let sortedResults;
  if (clampedWorkers > 1) {
    const chunkSize = Math.ceil(dealCount / clampedWorkers);
    const childResults = [];
    const childPromises = [];
    for (let w = 0; w < clampedWorkers; w++) {
      const startIdx = w * chunkSize;
      const endIdx = Math.min(startIdx + chunkSize, dealCount);
      if (startIdx >= dealCount) break;
      const indices = [];
      for (let j = startIdx; j < endIdx; j++) indices.push(j);
      childPromises.push(
        runWorkerChunk(indices, {
          seed: masterSeed,
          newAlgo: algoA,
          baseAlgo: algoB,
          newFlags,
          baseFlags
        }, hintOpts).then(({ results, telemetry: wt }) => {
          childResults.push(...results);
          mergeTelemetry(telemetry, wt);
        })
      );
    }
    await Promise.all(childPromises);
    sortedResults = validateAndSortPairResults(childResults, dealCount);
  } else {
    const ho = { ...hintOpts, _telemetry: telemetry };
    const cfg = { newAlgo: algoA, baseAlgo: algoB, newFlags, baseFlags };
    const localResults = [];
    for (let pairIdx = 0; pairIdx < dealCount; pairIdx++) {
      const deal = generateDuplexDeal(pairIdx, masterSeed);
      const legA = playDuplexLeg(deal, (seatIdx) => seatIdx % 2 === 0, cfg, ho);
      const legB = playDuplexLeg(deal, (seatIdx) => seatIdx % 2 === 1, cfg, ho);
      localResults.push({
        pairIdx,
        diff: legA.bankerPayoff + legB.idlePayoff,
        legABankerPayoff: legA.bankerPayoff,
        legBIdlePayoff: legB.idlePayoff,
        kouDiA: legA.kouDi,
        kouDiB: legB.kouDi,
        finalIdleScoreA: legA.finalIdleScore,
        finalIdleScoreB: legB.finalIdleScore,
        trumpSuitA: legA.trumpSuit,
        trumpSuitB: legB.trumpSuit,
        timing: [...legA.timing, ...legB.timing]
      });
    }
    sortedResults = validateAndSortPairResults(localResults, dealCount);
  }

  let winDeals = 0;
  let tieDeals = 0;
  const diffs = [];
  const allTimes = [];
  let bankerKeepBottom = 0;
  let idleKouDi = 0;
  let break120 = 0;
  for (const r of sortedResults) {
    // 复式单副平均净胜分差：aNet - bNet = (legA.bankerPayoff + legB.idlePayoff) / 2 - (legA.idlePayoff + legB.bankerPayoff) / 2 = legA.bankerPayoff + legB.idlePayoff（零和）
    const diff = r.diff;
    diffs.push(diff);
    if (diff > 0.001) winDeals++;
    else if (Math.abs(diff) <= 0.001) tieDeals++;
    if (!r.kouDiA) bankerKeepBottom++;
    if (r.kouDiA) idleKouDi++;
    if (r.finalIdleScoreA >= 120) break120++;
    if (Array.isArray(r.timing)) allTimes.push(...r.timing);
  }
  const summary = computeDiffsSummary(diffs);
  const timing = computeTimingStats(allTimes);
  if (allTimes.length > 0) assertFiniteP99(timing.p99Ms, `${algoA}_vs_${algoB}.p99Ms`);
  const lossDeals = dealCount - winDeals - tieDeals;
  return {
    algoA,
    algoB,
    deals: dealCount,
    avgDiff: summary.avgDiff,
    winDeals,
    tieDeals,
    lossDeals,
    elapsedMs: Date.now() - start,
    std: summary.std,
    se: summary.se,
    tStat: summary.tStat,
    signPValue: computeSignTestP(winDeals, winDeals + lossDeals),
    bankerKeepBottomRate: bankerKeepBottom / Math.max(1, dealCount),
    idleKouDiRate: idleKouDi / Math.max(1, dealCount),
    break120Rate: break120 / Math.max(1, dealCount),
    bigJokerAvgDiff: null,
    bigJokerCount: 0,
    median: summary.median,
    trimmedMean: summary.trimmedMean,
    maxContribution: summary.maxContribution,
    p5: summary.p5,
    p95: summary.p95,
    bigLossDeals: summary.bigLossCount,
    bigLossRate: summary.bigLossRate,
    extremeLossCount: summary.extremeLossCount,
    diffs,
    timing,
    telemetry: summarizeTelemetry(telemetry),
    workers: clampedWorkers,
    rawPairs: sortedResults.map(r => ({ pairIdx: r.pairIdx, diff: r.diff, trumpSuitA: r.trumpSuitA, trumpSuitB: r.trumpSuitB }))
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const legacyMode = argv.includes('--legacy') || process.env.BENCH_LEGACY === '1';
  const nonLegacyArgv = argv.filter(a => a !== '--legacy');
  if (nonLegacyArgv.length > 0 || process.env.BENCH_DUPLEX === '1') {
    try {
      const cfg = parseDuplexArgs(nonLegacyArgv);
      const result = runDuplexMode(cfg);
      if (result && typeof result.then === 'function') {
        result.catch((err) => {
          console.error(`DUPLEX-ERROR: ${err && err.message ? err.message : String(err)}`);
          process.exitCode = 1;
        });
      }
      return;
    } catch (err) {
      console.error(`DUPLEX-ERROR: ${err && err.message ? err.message : String(err)}`);
      process.exitCode = 1;
      return;
    }
  }
  const rawBenchSet = String(process.env.BENCH_SET || 'dev').trim().toLowerCase();
  if (!['dev', 'holdout', 'both'].includes(rawBenchSet)) {
    throw new Error(`未知的 BENCH_SET: "${process.env.BENCH_SET}"（仅支持 dev / holdout / both）`);
  }
  const benchSet = rawBenchSet;
  const dealCount = Math.max(8, Number(process.env.BENCH_DEALS) || 160);
  const workerCount = resolveBenchWorkerCount(process.env.BENCH_WORKERS);
  const baseMasterSeed = Number(process.env.BENCH_SEED) || 20261218;
  const detOpts = {
    worldCount: Number(process.env.BENCH_WORLDS) || 8,
    maxThinkMs: Number(process.env.BENCH_MAX_MS) || 500
  };
  const lockstepMode = process.env.BENCH_LOCKSTEP === '1';
  const budgetLabel = lockstepMode
    ? `${detOpts.worldCount} 世界/∞ms(lockstep确定性)`
    : `${detOpts.worldCount} 世界/${detOpts.maxThinkMs}ms`;
  const customPairsRaw = String(process.env.BENCH_PAIRS || '').trim();
  if (customPairsRaw) {
    const customMatchups = customPairsRaw
      .split(',')
      .map(s => s.trim().split(':').map(x => x.trim()))
      .filter(p => p.length === 2 && p[0] && p[1]);
    const setDefs = benchSet === 'both'
      ? [{ label: 'Dev', seedOffset: 0 }, { label: 'Holdout', seedOffset: 10000 }]
      : [{ label: benchSet === 'holdout' ? 'Holdout' : 'Dev', seedOffset: benchSet === 'holdout' ? 10000 : 0 }];
    const combinedByPair = new Map();
    for (const def of setDefs) {
      const deals = generateDeals(dealCount, def.seedOffset);
      console.log(`\n=== 攉龙 AI 自定义消融对比（${def.label} ${deals.length} 副牌 × 2 局交换庄闲，${budgetLabel}） ===`);
      for (const [a, b] of customMatchups) {
        const r = lockstepMode
          ? runDuplicateMatchupLockstep(deals, a, b, detOpts)
          : runDuplicateMatchup(deals, a, b, detOpts);
        printMatchupRow(r);
        const key = `${a}:${b}`;
        if (!combinedByPair.has(key)) combinedByPair.set(key, { algoA: a, algoB: b, diffs: [] });
        combinedByPair.get(key).diffs.push(...(r.diffs || []));
      }
    }
    if (setDefs.length > 1) {
      printCombinedStats([...combinedByPair.values()], budgetLabel);
    }
    return;
  }

  // Stage 102.1：默认基准仅保留现役 v5 vs v4 与线上两档；历史代际对照（含 v3 vs v2、v4-p0 vs v3）原样移至 --legacy 模式。
  // 注：ALL_OFF_AI_FLAGS 中 legacyLeadBonus=true 是旧基线固有语义（非遗漏关闭）。
  const defaultMatchups = [
    ['v5', 'v4']
  ];
  const legacyMatchups = [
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
  const matchups = legacyMode ? legacyMatchups : defaultMatchups;

  const runSet = async (label, deals, seed) => {
    const modeNote = legacyMode ? 'legacy全代际' : '默认精简: v5 vs v4 + 线上两档';
    console.log(`\n=== ${label}（${deals.length} 副牌 × 2 局交换庄闲，workers=${workerCount}，确定性档位 ${detOpts.worldCount} 世界，${modeNote}；ALL_OFF 中 legacyLeadBonus=true 为旧基线语义，非遗漏关闭） ===`);
    const results = [];
    const prodFlags = buildProductionEvalFlags();
    for (const [a, b] of matchups) {
      let r;
      if (!lockstepMode && a === 'v5' && b === 'v4') {
        // Stage 102：真实 v5（生产 DEFAULT_AI_FLAGS + 完整叫主扣底）vs v4（全关）多核复式对照
        r = await runAlignedMatchup(deals.length, seed, a, b, prodFlags, ALL_OFF_AI_FLAGS, workerCount, detOpts);
      } else {
        r = lockstepMode
          ? runDuplicateMatchupLockstep(deals, a, b, detOpts)
          : await runAlignedMatchup(deals.length, seed, a, b, ALL_OFF_AI_FLAGS, ALL_OFF_AI_FLAGS, workerCount, detOpts);
      }
      results.push(r);
      printMatchupRow(r);
    }
    const onlineDeals = Math.min(32, deals.length);
    console.log(`\n--- 全员满血统一算力对照档位（${onlineDeals} 副牌，80ms/18世界，不区分机器人与 VIP） ---`);
    const botOnlineRes = await runAlignedMatchup(onlineDeals, seed, 'v5', 'stage58', prodFlags, ALL_OFF_AI_FLAGS, workerCount, { worldCount: 18, maxThinkMs: 80 });
    console.log('  [满血机器人档 80ms/18世界]');
    printMatchupRow(botOnlineRes);
    const vipOnlineRes = await runAlignedMatchup(onlineDeals, seed, 'v5', 'stage58', prodFlags, ALL_OFF_AI_FLAGS, workerCount, { worldCount: 18, maxThinkMs: 80 });
    console.log('  [满血VIP提示档 80ms/18世界]');
    printMatchupRow(vipOnlineRes);
    return { results, botOnlineRes, vipOnlineRes };
  };

  const devDeals = generateDeals(dealCount, 0);
  const holdoutDeals = generateDeals(dealCount, 10000);

  let devRes, holdoutRes;
  if (benchSet === 'holdout') {
    holdoutRes = await runSet('Holdout 留出集', holdoutDeals, baseMasterSeed + 10000);
  } else if (benchSet === 'both') {
    devRes = await runSet('Dev 调参集', devDeals, baseMasterSeed);
    holdoutRes = await runSet('Holdout 留出集', holdoutDeals, baseMasterSeed + 10000);
  } else {
    devRes = await runSet('Dev 调参集', devDeals, baseMasterSeed);
  }

  if (devRes) {
    for (const r of devRes.results) {
      assert(
        r.avgDiff > 0,
        `预期 ${r.algoA} 复式场均净胜分高于 ${r.algoB}，实际为 ${r.avgDiff.toFixed(2)}`
      );
    }
    assert(devRes.botOnlineRes.avgDiff > 0, `预期满血机器人档位(80ms/18) v5 高于 stage58，实际为 ${devRes.botOnlineRes.avgDiff.toFixed(2)}`);
    assert(devRes.vipOnlineRes.avgDiff > 0, `预期满血VIP档位(80ms/18) v5 高于 stage58，实际为 ${devRes.vipOnlineRes.avgDiff.toFixed(2)}`);
    if (legacyMode) {
      console.log('✅ [--legacy] 全部历史版本及线上算力档位复式发牌对比检验通过：V5 > V4 > V4-p1 > V4-p0 > V3 > V2 > V1 > Stage58 > Basic！\n');
    } else {
      console.log('✅ 默认基准复式发牌对比检验通过：V5(生产flags+完整叫主扣底) > V4(ALL_OFF，含旧基线 legacyLeadBonus=true)，且线上机器人/VIP两档均 > stage58！\n');
    }
  }
  if (devRes && holdoutRes) {
    const combinedPairs = devRes.results.map((r, idx) => ({
      algoA: r.algoA,
      algoB: r.algoB,
      diffs: [...(r.diffs || []), ...((holdoutRes.results[idx] && holdoutRes.results[idx].diffs) || [])]
    }));
    printCombinedStats(combinedPairs, budgetLabel);
  }
  if (holdoutRes) {
    console.log(`Holdout 集 v5 vs v4 avgDiff: ${holdoutRes.results.find(r => r.algoA === 'v5' && r.algoB === 'v4').avgDiff.toFixed(2)}`);
  }
}

if (require.main === module) {
  Promise.resolve(main()).catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  });
}

module.exports = {
  generateDeals,
  playSingleDeal,
  playLockstepComparison,
  runDuplicateMatchup,
  runDuplicateMatchupLockstep,
  runAlignedMatchup,
  resolveBenchWorkerCount,
  playDuplexLeg,
  shouldApplyBidResult,
  VALID_BID_ACTIONS,
  parseDuplexArgs,
  computePairedTStat,
  computeTimingStats,
  createDealState,
  finalizeDeal,
  callAlgoHint,
  selectPlayedCards,
  applyDuplexPlay,
  buildAlignedDecisionGs,
  SEAT_TURN_ORDER,
  derivePairSeed,
  generateDuplexDeal,
  buildDealFromDeck,
  createTelemetry,
  mergeTelemetry,
  summarizeTelemetry,
  ABLATION_MATRIX_CONFIGS
};
