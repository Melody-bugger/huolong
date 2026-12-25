/**
 * 攉龙 AI 多核坐标寻优器（Stage 99 Wave 1）
 * 复用 benchmark-sim.js / benchmark-worker.js，仅搜索 4 个核心战术参数各 3 档并输出推荐 JSON，
 * 严禁自动修改任何业务源码。
 *
 * 用法：
 *   node app/scripts/tune-huolong-weights.js --workers 8 --pairs 150 --train-seeds 20261224,20261225 --rounds 1
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { Worker, isMainThread, workerData } = require('worker_threads');

if (!isMainThread) {
  // 在加载 benchmark-worker / benchmark-sim / ai-tactics 之前，于 worker 内存内注入 2 个阈值参数
  const tuneParams = (workerData && workerData.tuneParams) || {};
  const aiTacticsPath = require.resolve('../games/huolong/ai-tactics');
  let src = fs.readFileSync(aiTacticsPath, 'utf8');

  if (tuneParams.BOTTOM_SAFE_THRESHOLD !== undefined) {
    const targetBottom = 'if (bottomSafety >= 0.65)';
    if (!src.includes(targetBottom)) {
      throw new Error(`tune-huolong-weights: 未找到 ${targetBottom} 于 ${aiTacticsPath}`);
    }
    src = src.replace(targetBottom, `if (bottomSafety >= ${Number(tuneParams.BOTTOM_SAFE_THRESHOLD)})`);
  }

  if (tuneParams.BID_CALL_POWER_MIN !== undefined) {
    const targetBid = 'if (sc.callPower >= 48 && sc.T >= 6)';
    if (!src.includes(targetBid)) {
      throw new Error(`tune-huolong-weights: 未找到 ${targetBid} 于 ${aiTacticsPath}`);
    }
    src = src.replace(targetBid, `if (sc.callPower >= ${Number(tuneParams.BID_CALL_POWER_MIN)} && sc.T >= 6)`);
  }

  const mod = new Module(aiTacticsPath, module);
  mod.filename = aiTacticsPath;
  mod.paths = Module._nodeModulePaths(path.dirname(aiTacticsPath));
  require.cache[aiTacticsPath] = mod;
  mod._compile(src, aiTacticsPath);
  mod.loaded = true;

  require('./benchmark-worker');
} else {
  const {
    computePairedTStat,
    computeTimingStats,
    quantileSorted,
    createTelemetry,
    mergeTelemetry
  } = require('./benchmark-sim');
  const { DEFAULT_AI_FLAGS } = require('../games/huolong/ai/card-utils');

  const PARAM_GRID = Object.freeze({
    BOTTOM_SAFE_THRESHOLD: Object.freeze([0.60, 0.65, 0.72]),
    BID_CALL_POWER_MIN: Object.freeze([42, 46, 50]),
    FOLLOW_RUFF_PARTNER_VOID_BONUS: Object.freeze([12, 16, 20]),
    SMART_LEAD_ENEMY_VOID_PENALTY: Object.freeze([12, 16, 22])
  });

  const DEFAULT_PARAMS = Object.freeze({
    BOTTOM_SAFE_THRESHOLD: 0.65,
    BID_CALL_POWER_MIN: 48,
    FOLLOW_RUFF_PARTNER_VOID_BONUS: 12,
    SMART_LEAD_ENEMY_VOID_PENALTY: 16
  });

  function buildEvalFlags() {
    return {
      enableTactics: DEFAULT_AI_FLAGS.tactics !== false,
      tacticsBottom: true,
      tacticsBid: true,
      enableBid: true,
      tacticsFollowRuff: true,
      tacticsSmartLead: true,
      enableBayesian: true,
      enableEquivTt: true,
      enablePimc: false,
      enableMidPimc: false,
      tacticsLeadThrow: false,
      tacticsThreshold: false,
      tacticsEndgameHeur: false,
      legacyLeadBonus: true
    };
  }

  function parseArgs(argv = process.argv.slice(2)) {
    const opts = {
      workers: Math.max(1, Math.min(os.cpus().length - 1, 8)),
      pairs: 150,
      trainSeeds: [20261224, 20261225],
      rounds: 1,
      worlds: 8,
      maxMs: 500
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
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      if (key === 'workers') {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1) throw new Error(`--workers 必须为正整数，实际: ${raw}`);
        opts.workers = n;
        continue;
      }
      if (key === 'pairs') {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 2) throw new Error(`--pairs 必须为 >=2 的整数，实际: ${raw}`);
        opts.pairs = n;
        continue;
      }
      if (key === 'train-seeds') {
        const seeds = String(raw).split(',').map(s => s.trim()).filter(Boolean).map(Number);
        if (seeds.length === 0 || !seeds.every(Number.isInteger)) {
          throw new Error(`--train-seeds 必须为逗号分隔的整数，实际: ${raw}`);
        }
        opts.trainSeeds = seeds;
        continue;
      }
      if (key === 'rounds') {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1) throw new Error(`--rounds 必须为正整数，实际: ${raw}`);
        opts.rounds = n;
        continue;
      }
      if (key === 'worlds' || key === 'max-ms') {
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0) throw new Error(`--${key} 必须为正数，实际: ${raw}`);
        if (key === 'worlds') opts.worlds = n;
        else opts.maxMs = n;
        continue;
      }
      throw new Error(`未知参数: --${key}`);
    }
    return opts;
  }

  function paramKey(params) {
    return Object.keys(PARAM_GRID).map(k => `${k}=${params[k]}`).join('|');
  }

  function runTunedWorkerChunk(pairIndices, seed, params, evalFlags, opts) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(__filename, {
        workerData: {
          pairIndices,
          masterSeed: seed,
          newAlgo: 'v5',
          baseAlgo: 'v5',
          newFlags: evalFlags,
          hintOpts: { worldCount: opts.worlds, maxThinkMs: opts.maxMs },
          tuneParams: { ...params }
        },
        env: {
          ...process.env,
          HUOLONG_FOLLOW_RUFF_PARTNER_VOID_BONUS: String(params.FOLLOW_RUFF_PARTNER_VOID_BONUS),
          HUOLONG_SMART_LEAD_ENEMY_VOID_PENALTY: String(params.SMART_LEAD_ENEMY_VOID_PENALTY)
        }
      });
      let settled = false;
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(value);
      };
      worker.on('message', (msg) => {
        if (msg && msg.ok) finish(null, { results: msg.results, telemetry: msg.telemetry });
        else finish(new Error((msg && msg.error) || 'Tune worker failed'));
      });
      worker.on('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));
      worker.on('exit', (code) => {
        if (!settled) finish(new Error(`Tune worker exited without reporting result (code ${code})`));
        else if (code !== 0) finish(new Error(`Tune worker exited with code ${code}`));
      });
    });
  }

  async function evaluateParamsMultiWorker(params, opts, evalFlags = buildEvalFlags(), cache = null) {
    const key = paramKey(params);
    if (cache && cache.has(key)) return cache.get(key);
    const wallStart = Date.now();
    const allDiffs = [];
    const allTimes = [];
    const telemetry = createTelemetry();
    const workerCount = Math.max(1, opts.workers);

    for (const seed of opts.trainSeeds) {
      const chunkSize = Math.ceil(opts.pairs / workerCount);
      const childResults = [];
      const childPromises = [];
      for (let w = 0; w < workerCount; w++) {
        const startIdx = w * chunkSize;
        const endIdx = Math.min(startIdx + chunkSize, opts.pairs);
        if (startIdx >= opts.pairs) break;
        const indices = [];
        for (let j = startIdx; j < endIdx; j++) indices.push(j);
        childPromises.push(
          runTunedWorkerChunk(indices, seed, params, evalFlags, opts).then(({ results, telemetry: wt }) => {
            childResults.push(...results);
            mergeTelemetry(telemetry, wt);
          })
        );
      }
      await Promise.all(childPromises);
      childResults.sort((a, b) => a.pairIdx - b.pairIdx);
      for (const wr of childResults) {
        allDiffs.push(wr.diff);
        allTimes.push(...wr.timing);
      }
    }

    const stats = computePairedTStat(allDiffs);
    const timing = computeTimingStats(allTimes);
    const sortedTimes = [...allTimes].sort((a, b) => a - b);
    const p99Ms = quantileSorted(sortedTimes, 0.99);
    const wallSec = (Date.now() - wallStart) / 1000;
    const summary = {
      params: { ...params },
      pairs: allDiffs.length,
      d: Number(stats.mean.toFixed(4)),
      sd: Number(stats.sd.toFixed(4)),
      SE: Number(stats.se.toFixed(4)),
      t: Number.isFinite(stats.t) ? Number(stats.t.toFixed(4)) : stats.t,
      meanMs: Number((timing.meanMs || 0).toFixed(3)),
      p99Ms: Number((p99Ms || 0).toFixed(3)),
      decisions: timing.count,
      wallSec: Number(wallSec.toFixed(2)),
      actualBottomCalls: telemetry.actualBottomCalls,
      actualBottomDiffs: telemetry.actualBottomDiffs,
      actualBidCalls: telemetry.actualBidCalls,
      actualBidDiffs: telemetry.actualBidDiffs
    };
    if (cache) cache.set(key, summary);
    return summary;
  }

  async function runCoordinateSearch(opts) {
    const evalFlags = buildEvalFlags();
    const cache = new Map();
    const history = [];
    const paramNames = Object.keys(PARAM_GRID);

    console.log(`=== 攉龙 AI 多核坐标寻优（workers=${opts.workers} pairs=${opts.pairs}/seed trainSeeds=${opts.trainSeeds.join(',')} rounds=${opts.rounds} worlds=${opts.worlds}/${opts.maxMs}ms）===`);
    console.log('仅输出推荐 JSON，严禁自动修改业务源码。');

    const baseline = await evaluateParamsMultiWorker(DEFAULT_PARAMS, opts, evalFlags, cache);
    console.log(`[BASELINE] d=${baseline.d.toFixed(4)} SE=${baseline.SE.toFixed(4)} t=${baseline.t.toFixed(3)} meanMs=${baseline.meanMs.toFixed(3)} p99Ms=${baseline.p99Ms.toFixed(3)} wallSec=${baseline.wallSec.toFixed(2)} params=${JSON.stringify(baseline.params)}`);

    let current = { ...DEFAULT_PARAMS };
    let best = baseline;

    for (let round = 1; round <= opts.rounds; round++) {
      console.log(`\n--- Round ${round}/${opts.rounds} ---`);
      for (const name of paramNames) {
        const candidates = PARAM_GRID[name];
        for (const value of candidates) {
          const candParams = { ...current, [name]: value };
          const res = await evaluateParamsMultiWorker(candParams, opts, evalFlags, cache);
          const accepted = res.d > best.d;
          history.push({ round, param: name, value, accepted, ...res });
          console.log(`  [${name}=${value}] d=${res.d.toFixed(4)} SE=${res.SE.toFixed(4)} t=${res.t.toFixed(3)} meanMs=${res.meanMs.toFixed(3)} p99Ms=${res.p99Ms.toFixed(3)} wallSec=${res.wallSec.toFixed(2)}${accepted ? ' *BEST*' : ''}`);
          if (accepted) {
            current = candParams;
            best = res;
          }
        }
      }
    }

    const output = {
      config: {
        workers: opts.workers,
        pairsPerSeed: opts.pairs,
        trainSeeds: opts.trainSeeds,
        rounds: opts.rounds,
        worlds: opts.worlds,
        maxMs: opts.maxMs,
        evalFlags
      },
      searchSpace: PARAM_GRID,
      baseline,
      recommended: best,
      deltaD: Number((best.d - baseline.d).toFixed(4)),
      history
    };
    console.log(`\nTUNE_RECOMMENDATION_JSON=${JSON.stringify(output, null, 2)}`);
    return output;
  }

  if (require.main === module) {
    Promise.resolve()
      .then(() => runCoordinateSearch(parseArgs()))
      .catch((err) => {
        console.error(`TUNE-ERROR: ${err && err.message ? err.message : String(err)}`);
        process.exitCode = 1;
      });
  }

  module.exports = {
    PARAM_GRID,
    DEFAULT_PARAMS,
    parseArgs,
    evaluateParamsMultiWorker,
    runCoordinateSearch
  };
}
