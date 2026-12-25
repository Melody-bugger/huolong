/**
 * Stage 92 任务 A：worker_threads 工作脚本
 * 每个 worker 处理分配的 pairIdx 列表，使用与单线程一致的 pairIdx 派生种子，
 * 结果按 pairIdx 返回主线程排序汇总；遥测在 worker 内累积后回传。
 */
const { workerData, parentPort } = require('worker_threads');
const { generateDuplexDeal, playDuplexLeg, createTelemetry } = require('./benchmark-huolong-ai');

const { pairIndices, masterSeed, newAlgo, baseAlgo, newFlags, hintOpts } = workerData;

try {
  const telemetry = createTelemetry();
  const results = [];
  for (const pairIdx of pairIndices) {
    const deal = generateDuplexDeal(pairIdx, masterSeed);
    const cfg = { newAlgo, baseAlgo, newFlags };
    const ho = { ...(hintOpts || {}), _telemetry: telemetry };
    const legA = playDuplexLeg(deal, (seatIdx) => seatIdx % 2 === 0, cfg, ho);
    const legB = playDuplexLeg(deal, (seatIdx) => seatIdx % 2 === 1, cfg, ho);
    results.push({
      pairIdx,
      diff: legA.bankerPayoff + legB.idlePayoff,
      timing: [...legA.timing, ...legB.timing]
    });
  }
  parentPort.postMessage({ ok: true, results, telemetry });
} catch (err) {
  parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
}
