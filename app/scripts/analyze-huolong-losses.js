/**
 * Stage 105: 攉龙 AI 开发集失分归因分析器（v5 生产 DEFAULT_AI_FLAGS vs v4 ALL_OFF_AI_FLAGS）
 * 严格禁用一切已开封/保留留出种子，仅允许在开发集上运行；诊断 JSON 必须输出到仓库外（如 os.tmpdir()）。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');

const LOSS_BUCKETS = Object.freeze([
  'BID_DIFF',
  'BOTTOM_CAPTURED',
  'THROW_FAILURE',
  'BIG_POINT_TRICK',
  'ENDGAME_LAST3',
  'TRICK_GRIND_OTHER'
]);

function classifyLossBucket(pair) {
  const tA = pair && pair.legA ? pair.legA.trace : null;
  const tB = pair && pair.legB ? pair.legB.trace : null;
  if (!tA || !tB) return 'TRICK_GRIND_OTHER';

  // 1) BID_DIFF
  if (tA.trumpSuit !== tB.trumpSuit || tA.declarerSide !== tB.declarerSide) {
    return 'BID_DIFF';
  }
  // 2) BOTTOM_CAPTURED
  const v5DeclLeg = tA.treatmentIsDeclarer ? tA : tB;
  const v4DeclLeg = tA.treatmentIsDeclarer ? tB : tA;
  const bottomPenaltyDiff = (v5DeclLeg.bottomBonusPoints || 0) - (v4DeclLeg.bottomBonusPoints || 0);
  if (
    bottomPenaltyDiff >= 20 ||
    (v5DeclLeg.bottomCapturedByDefenders && !v4DeclLeg.bottomCapturedByDefenders && (v5DeclLeg.bottomBonusPoints || 0) > 0)
  ) {
    return 'BOTTOM_CAPTURED';
  }
  // 3) THROW_FAILURE
  if ((tA.throwFailuresTreatment || 0) + (tB.throwFailuresTreatment || 0) > 0) {
    return 'THROW_FAILURE';
  }
  // 4) BIG_POINT_TRICK
  const bigTricks = [
    ...(Array.isArray(tA.bigPointTricksLost) ? tA.bigPointTricksLost : []),
    ...(Array.isArray(tB.bigPointTricksLost) ? tB.bigPointTricksLost : [])
  ].filter(tr => tr && (tr.points || 0) >= 25);
  const bigSum = bigTricks.reduce((s, tr) => s + (tr.points || 0), 0);
  if (bigSum >= 25) {
    return 'BIG_POINT_TRICK';
  }
  // 5) ENDGAME_LAST3
  const endgamePts = (tA.endgameLast3LossPoints || 0) + (tB.endgameLast3LossPoints || 0);
  const loss = Math.abs(pair.pairDiff || 0);
  if (endgamePts >= 15 && endgamePts >= loss * 0.4) {
    return 'ENDGAME_LAST3';
  }
  // 6) TRICK_GRIND_OTHER
  return 'TRICK_GRIND_OTHER';
}

function summarizeLossAnalysis(pairs, topN = 5) {
  let v5Wins = 0;
  let v5Ties = 0;
  let v5Losses = 0;
  let diffSum = 0;
  let totalLossPoints = 0;

  const bucketStats = {};
  for (const b of LOSS_BUCKETS) bucketStats[b] = { bucket: b, count: 0, lossPoints: 0 };

  const mkDeclStats = () => ({ legs: 0, defenderScoreSum: 0, capturedLegs: 0, bottomPointsSum: 0, capturedBonusSum: 0 });
  const mkDefStats = () => ({ legs: 0, capturedLegs: 0, tablePointsSum: 0 });
  const v5Decl = mkDeclStats();
  const v4Decl = mkDeclStats();
  const v5Def = mkDefStats();
  const v4Def = mkDefStats();

  const bidDiff = { count: 0, v5Wins: 0, v5Ties: 0, v5Losses: 0, diffSum: 0 };
  const annotated = [];

  for (const pair of pairs) {
    const d = pair.pairDiff;
    diffSum += d;
    if (d > 0.001) v5Wins++;
    else if (Math.abs(d) <= 0.001) v5Ties++;
    else v5Losses++;

    const tA = pair.legA.trace;
    const tB = pair.legB.trace;
    const v5DeclLeg = tA.treatmentIsDeclarer ? tA : tB;
    const v4DeclLeg = tA.treatmentIsDeclarer ? tB : tA;

    v5Decl.legs++;
    v5Decl.defenderScoreSum += v5DeclLeg.totalDefenderPoints || 0;
    v5Decl.bottomPointsSum += v5DeclLeg.bottomPoints || 0;
    if (v5DeclLeg.bottomCapturedByDefenders) {
      v5Decl.capturedLegs++;
      v5Decl.capturedBonusSum += v5DeclLeg.bottomBonusPoints || 0;
    }
    v4Decl.legs++;
    v4Decl.defenderScoreSum += v4DeclLeg.totalDefenderPoints || 0;
    v4Decl.bottomPointsSum += v4DeclLeg.bottomPoints || 0;
    if (v4DeclLeg.bottomCapturedByDefenders) {
      v4Decl.capturedLegs++;
      v4Decl.capturedBonusSum += v4DeclLeg.bottomBonusPoints || 0;
    }

    // 当 v4 坐庄时，v5 为闲家；当 v5 坐庄时，v4 为闲家
    v5Def.legs++;
    v5Def.tablePointsSum += v4DeclLeg.defenderTablePoints || 0;
    if (v4DeclLeg.bottomCapturedByDefenders) v5Def.capturedLegs++;
    v4Def.legs++;
    v4Def.tablePointsSum += v5DeclLeg.defenderTablePoints || 0;
    if (v5DeclLeg.bottomCapturedByDefenders) v4Def.capturedLegs++;

    if (tA.trumpSuit !== tB.trumpSuit || tA.declarerSide !== tB.declarerSide) {
      bidDiff.count++;
      bidDiff.diffSum += d;
      if (d > 0.001) bidDiff.v5Wins++;
      else if (Math.abs(d) <= 0.001) bidDiff.v5Ties++;
      else bidDiff.v5Losses++;
    }

    let bucket = null;
    if (d < 0) {
      bucket = classifyLossBucket(pair);
      const loss = -d;
      totalLossPoints += loss;
      bucketStats[bucket].count++;
      bucketStats[bucket].lossPoints += loss;
    }
    annotated.push({ pair, bucket });
  }

  const buckets = LOSS_BUCKETS.map((b) => {
    const st = bucketStats[b];
    return {
      bucket: b,
      count: st.count,
      lossPoints: Number(st.lossPoints.toFixed(2)),
      countPct: v5Losses > 0 ? Number(((st.count / v5Losses) * 100).toFixed(2)) : 0,
      lossPct: totalLossPoints > 0 ? Number(((st.lossPoints / totalLossPoints) * 100).toFixed(2)) : 0,
      avgLoss: st.count > 0 ? Number((st.lossPoints / st.count).toFixed(2)) : 0
    };
  });

  const finalizeDecl = (s) => ({
    legs: s.legs,
    avgDefenderScore: s.legs > 0 ? Number((s.defenderScoreSum / s.legs).toFixed(2)) : 0,
    capturedRatePct: s.legs > 0 ? Number(((s.capturedLegs / s.legs) * 100).toFixed(2)) : 0,
    avgBottomPoints: s.legs > 0 ? Number((s.bottomPointsSum / s.legs).toFixed(2)) : 0,
    avgCapturedBonus: s.capturedLegs > 0 ? Number((s.capturedBonusSum / s.capturedLegs).toFixed(2)) : 0
  });
  const finalizeDef = (s) => ({
    legs: s.legs,
    captureSuccessRatePct: s.legs > 0 ? Number(((s.capturedLegs / s.legs) * 100).toFixed(2)) : 0,
    avgTablePoints: s.legs > 0 ? Number((s.tablePointsSum / s.legs).toFixed(2)) : 0
  });

  const topWorstPairs = annotated
    .slice()
    .sort((a, b) => a.pair.pairDiff - b.pair.pairDiff)
    .slice(0, Math.max(0, topN))
    .map(({ pair, bucket }) => {
      const tA = pair.legA.trace;
      const tB = pair.legB.trace;
      const allLost = [
        ...(tA.bigPointTricksLost || []).map(x => ({ leg: 'A', ...x })),
        ...(tB.bigPointTricksLost || []).map(x => ({ leg: 'B', ...x }))
      ].sort((a, b) => b.points - a.points || b.trickNo - a.trickNo);
      return {
        seed: pair.seed,
        pairIdx: pair.pairIdx,
        pairDiff: Number(pair.pairDiff.toFixed(2)),
        bucket: bucket || classifyLossBucket(pair),
        legA_summary: {
          trump: tA.trumpSuit,
          bid: tA.bidSummary,
          bottomPts: tA.bottomPoints,
          captured: tA.bottomCapturedByDefenders,
          bottomBonus: tA.bottomBonusPoints,
          defTablePts: tA.defenderTablePoints,
          defTotalPts: tA.totalDefenderPoints,
          last3Loss: tA.endgameLast3LossPoints
        },
        legB_summary: {
          trump: tB.trumpSuit,
          bid: tB.bidSummary,
          bottomPts: tB.bottomPoints,
          captured: tB.bottomCapturedByDefenders,
          bottomBonus: tB.bottomBonusPoints,
          defTablePts: tB.defenderTablePoints,
          defTotalPts: tB.totalDefenderPoints,
          last3Loss: tB.endgameLast3LossPoints
        },
        worstTrick: allLost[0] || null
      };
    });

  return {
    summary: {
      totalPairs: pairs.length,
      v5Wins,
      v5Ties,
      v5Losses,
      winRatePct: pairs.length > 0 ? Number(((v5Wins / pairs.length) * 100).toFixed(2)) : 0,
      avgPairDiff: pairs.length > 0 ? Number((diffSum / pairs.length).toFixed(4)) : 0,
      totalLossPoints: Number(totalLossPoints.toFixed(2))
    },
    buckets,
    roleHealth: {
      v5DeclarerLegs: finalizeDecl(v5Decl),
      v4DeclarerLegs: finalizeDecl(v4Decl),
      v5DefenderLegs: finalizeDef(v5Def),
      v4DefenderLegs: finalizeDef(v4Def)
    },
    bidDiffPairs: {
      count: bidDiff.count,
      v5Wins: bidDiff.v5Wins,
      v5Ties: bidDiff.v5Ties,
      v5Losses: bidDiff.v5Losses,
      avgPairDiff: bidDiff.count > 0 ? Number((bidDiff.diffSum / bidDiff.count).toFixed(4)) : 0
    },
    topWorstPairs
  };
}

if (!isMainThread) {
  const { generateDuplexDeal, runDuplexPair } = require('./benchmark-sim');
  const { pairIndices, masterSeed, newAlgo, baseAlgo, newFlags, baseFlags, hintOpts } = workerData;
  try {
    const results = [];
    for (const pairIdx of pairIndices) {
      const deal = generateDuplexDeal(pairIdx, masterSeed);
      const pr = runDuplexPair(pairIdx, deal, { newAlgo, baseAlgo, newFlags, baseFlags }, { ...hintOpts, collectTrace: true });
      results.push({
        seed: masterSeed,
        pairIdx: pr.pairIdx,
        pairDiff: pr.pairDiff,
        legA: { trace: pr.legA.trace, bankerPayoff: pr.legA.bankerPayoff, idlePayoff: pr.legA.idlePayoff },
        legB: { trace: pr.legB.trace, bankerPayoff: pr.legB.bankerPayoff, idlePayoff: pr.legB.idlePayoff }
      });
    }
    parentPort.postMessage({ ok: true, results });
  } catch (err) {
    parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
  }
} else {
  const { ALL_OFF_AI_FLAGS, buildProductionEvalFlags, validateAndSortPairResults } = require('./benchmark-sim');
  const { ALL_RESERVED_HOLDOUT_SEEDS } = require('./tune-huolong-weights');

  function parseArgs(argv = process.argv.slice(2)) {
    const cfg = {
      seeds: [20261224, 20261225],
      pairs: 200,
      workers: 8,
      top: 5,
      worlds: 8,
      maxMs: 500,
      outJson: path.join(os.tmpdir(), 'stage105-loss-analysis.json')
    };
    const take = (key, i, inlineVal) => {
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
      const raw = take(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      if (key === 'seeds') {
        const list = String(raw).split(',').map(s => s.trim()).filter(Boolean).map(Number);
        if (list.length === 0 || !list.every(Number.isInteger)) throw new Error(`--seeds 非法: ${raw}`);
        cfg.seeds = list;
      } else if (key === 'pairs') {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1) throw new Error(`--pairs 必须为正整数: ${raw}`);
        cfg.pairs = n;
      } else if (key === 'workers') {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1 || n > 8) throw new Error(`--workers 必须为 1..8: ${raw}`);
        cfg.workers = n;
      } else if (key === 'top') {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1) throw new Error(`--top 必须为正整数: ${raw}`);
        cfg.top = n;
      } else if (key === 'worlds') {
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0) throw new Error(`--worlds 非法: ${raw}`);
        cfg.worlds = n;
      } else if (key === 'max-ms') {
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0) throw new Error(`--max-ms 非法: ${raw}`);
        cfg.maxMs = n;
      } else if (key === 'out-json') {
        cfg.outJson = String(raw).trim();
      } else {
        throw new Error(`未知参数: --${key}`);
      }
    }
    return cfg;
  }

  function assertNoReservedSeeds(seeds) {
    const reserved = new Set(ALL_RESERVED_HOLDOUT_SEEDS);
    const hits = seeds.filter(s => reserved.has(s));
    if (hits.length > 0) {
      throw new Error(`禁止使用已开封/保留留出种子进行诊断: ${hits.join(',')}`);
    }
  }

  function runWorkerChunk(pairIndices, seed, opts) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(__filename, {
        workerData: {
          pairIndices,
          masterSeed: seed,
          newAlgo: 'v5',
          baseAlgo: 'v4',
          newFlags: buildProductionEvalFlags(),
          baseFlags: ALL_OFF_AI_FLAGS,
          hintOpts: { worldCount: opts.worlds, maxThinkMs: opts.maxMs }
        }
      });
      let msgOk = null;
      let wErr = null;
      worker.on('message', (msg) => {
        if (msg && msg.ok) msgOk = msg;
        else wErr = new Error((msg && msg.error) || 'Analyzer worker failed');
      });
      worker.on('error', (err) => { wErr = err instanceof Error ? err : new Error(String(err)); });
      worker.on('exit', (code) => {
        if (code !== 0) reject(wErr || new Error(`Analyzer worker exited with code ${code}`));
        else if (wErr) reject(wErr);
        else if (!msgOk) reject(new Error(`Analyzer worker exited without result (code ${code})`));
        else resolve(msgOk.results);
      });
    });
  }

  function printMarkdownReport(report) {
    const s = report.summary;
    const rh = report.roleHealth;
    const bd = report.bidDiffPairs;
    console.log('\n## Stage 105 开发集失分归因总览');
    console.log(`| 副数 | v5 胜 | 平 | v5 负 | 胜率 | 场均净胜(pairDiff) | 总丢分 |`);
    console.log(`| --- | --- | --- | --- | --- | --- | --- |`);
    console.log(`| ${s.totalPairs} | ${s.v5Wins} | ${s.v5Ties} | ${s.v5Losses} | ${s.winRatePct}% | ${s.avgPairDiff >= 0 ? '+' : ''}${s.avgPairDiff} | ${s.totalLossPoints} |`);

    console.log('\n## 6 桶互斥归因表');
    console.log(`| 桶 | 副数 | 副数占比 | 丢分合计 | 丢分占比 | 均丢分 |`);
    console.log(`| --- | --- | --- | --- | --- | --- |`);
    for (const b of report.buckets) {
      console.log(`| ${b.bucket} | ${b.count} | ${b.countPct}% | ${b.lossPoints} | ${b.lossPct}% | ${b.avgLoss} |`);
    }

    console.log('\n## 庄闲健康指标');
    console.log(`| 角色 | 腿数 | 闲均得分/捡桌分 | 被抠底率/抠底成功率 | 均埋底分 | 被抠均失底加分 |`);
    console.log(`| --- | --- | --- | --- | --- | --- |`);
    console.log(`| v5 坐庄 | ${rh.v5DeclarerLegs.legs} | ${rh.v5DeclarerLegs.avgDefenderScore} | ${rh.v5DeclarerLegs.capturedRatePct}% | ${rh.v5DeclarerLegs.avgBottomPoints} | ${rh.v5DeclarerLegs.avgCapturedBonus} |`);
    console.log(`| v4 坐庄 | ${rh.v4DeclarerLegs.legs} | ${rh.v4DeclarerLegs.avgDefenderScore} | ${rh.v4DeclarerLegs.capturedRatePct}% | ${rh.v4DeclarerLegs.avgBottomPoints} | ${rh.v4DeclarerLegs.avgCapturedBonus} |`);
    console.log(`| v5 闲家 | ${rh.v5DefenderLegs.legs} | ${rh.v5DefenderLegs.avgTablePoints} | ${rh.v5DefenderLegs.captureSuccessRatePct}% | - | - |`);
    console.log(`| v4 闲家 | ${rh.v4DefenderLegs.legs} | ${rh.v4DefenderLegs.avgTablePoints} | ${rh.v4DefenderLegs.captureSuccessRatePct}% | - | - |`);

    console.log('\n## bidDiffPairs（两腿叫主不同）');
    console.log(`- 副数=${bd.count}，v5 胜/平/负=${bd.v5Wins}/${bd.v5Ties}/${bd.v5Losses}，平均 pairDiff=${bd.avgPairDiff}`);

    console.log('\n## Top 败局');
    console.log(`| seed | pairIdx | pairDiff | bucket | legA(主/底/抠/总分) | legB(主/底/抠/总分) | worstTrick |`);
    console.log(`| --- | --- | --- | --- | --- | --- | --- |`);
    for (const w of report.topWorstPairs) {
      const la = w.legA_summary;
      const lb = w.legB_summary;
      const wt = w.worstTrick ? `${w.worstTrick.leg}#${w.worstTrick.trickNo}:${w.worstTrick.points}分(${w.worstTrick.treatmentRole})` : 'none';
      console.log(`| ${w.seed} | ${w.pairIdx} | ${w.pairDiff} | ${w.bucket} | ${la.trump}/${la.bottomPts}/${la.captured ? '抠' : '保'}/${la.defTotalPts} | ${lb.trump}/${lb.bottomPts}/${lb.captured ? '抠' : '保'}/${lb.defTotalPts} | ${wt} |`);
    }
  }

  async function main() {
    const opts = parseArgs();
    assertNoReservedSeeds(opts.seeds);
    const repoRoot = path.resolve(__dirname, '../..');
    const resolvedOut = path.resolve(opts.outJson);
    if (resolvedOut.toLowerCase().startsWith(repoRoot.toLowerCase())) {
      throw new Error(`--out-json 必须输出到仓库目录之外: ${resolvedOut}`);
    }
    const allPairs = [];
    for (const seed of opts.seeds) {
      const chunkSize = Math.ceil(opts.pairs / opts.workers);
      const bucket = [];
      const tasks = [];
      for (let w = 0; w < opts.workers; w++) {
        const start = w * chunkSize;
        const end = Math.min(start + chunkSize, opts.pairs);
        if (start >= opts.pairs) break;
        const indices = [];
        for (let j = start; j < end; j++) indices.push(j);
        tasks.push(runWorkerChunk(indices, seed, opts).then(res => bucket.push(...res)));
      }
      await Promise.all(tasks);
      const sorted = validateAndSortPairResults(bucket, opts.pairs);
      allPairs.push(...sorted);
    }
    const gitHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', cwd: repoRoot }).trim();
    const gitDirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8', cwd: repoRoot }).trim().length > 0;
    const analysis = summarizeLossAnalysis(allPairs, opts.top);
    const payload = {
      gitHead,
      gitDirty,
      nodeVersion: process.version,
      seeds: opts.seeds,
      pairsPerSeed: opts.pairs,
      ...analysis
    };
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    fs.writeFileSync(resolvedOut, JSON.stringify(payload, null, 2), 'utf8');
    printMarkdownReport(payload);
    console.log(`\nLOSS_ANALYSIS_JSON=${resolvedOut}`);
  }

  if (require.main === module) {
    Promise.resolve(main()).catch((err) => {
      console.error(`ANALYZE-ERROR: ${err && err.message ? err.message : String(err)}`);
      process.exitCode = 1;
    });
  }

  module.exports = {
    LOSS_BUCKETS,
    classifyLossBucket,
    summarizeLossAnalysis,
    assertNoReservedSeeds
  };
}
