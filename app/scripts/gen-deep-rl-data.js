// Stage 124: on-policy Monte Carlo returns, no heuristic/teacher scores in labels.
'use strict';
const fs = require('fs'), path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const GEN0 = Object.freeze(Array.from({ length: 14 }, (_, i) => 20260301 + i));
const GEN1 = Object.freeze(Array.from({ length: 14 }, (_, i) => 20260401 + i));
const VAL = Object.freeze([20260399]);
const EXTRA = Object.freeze([20261224, 20261225, 20280101, 20280102, 20280103, 20280104, 20270202, 20270203, 20270204, 20270205]);
function assertSeeds(seeds, reserved, mode) {
  if (!Array.isArray(reserved) || reserved.length < 36) throw Error('Missing full reserved seed registry');
  const blocked = new Set([...reserved, ...EXTRA]);
  for (const s of [...GEN0, ...GEN1, ...VAL]) if (blocked.has(s)) throw Error('Configured seed leak ' + s);
  const allowed = mode === 'deep' ? GEN1 : [...GEN0, ...VAL];
  if (!seeds.length || new Set(seeds).size !== seeds.length || seeds.some(s => !Number.isInteger(s) || blocked.has(s) || !allowed.includes(s))) throw Error('Forbidden/invalid requested seeds');
}
function options(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) { if (!argv[i].startsWith('--') || argv[i + 1] == null) throw Error('Expected --key value'); o[argv[i].slice(2)] = argv[i + 1]; }
  const seeds = (o.seeds || '').split(',').filter(Boolean).map(Number), mode = o.mode || 'v2';
  if (!['v2', 'deep'].includes(mode)) throw Error('mode must be v2/deep');
  const pairs = Number(o.pairs), workers = Number(o.workers || 14), epsilon = Number(o.epsilon ?? (mode === 'v2' ? 0.2 : 0.15));
  if (!Number.isInteger(pairs) || pairs < 1 || !Number.isInteger(workers) || workers < 1 || workers > 14 || !(epsilon >= 0 && epsilon <= 1)) throw Error('Invalid pairs/workers/epsilon');
  if (seeds.includes(20260399) && (seeds.length !== 1 || epsilon !== 0 || mode !== 'v2')) throw Error('Validation must be isolated v2 epsilon=0');
  if (!o['out-dir']) throw Error('Missing out-dir');
  const outDir = path.resolve(o['out-dir']), dataRoot = path.resolve('E:/huolong-ml-data/stage124');
  if (!outDir.toLowerCase().startsWith((dataRoot + path.sep).toLowerCase())) throw Error('Output must be outside repository, under ' + dataRoot);
  if (mode === 'deep' && !o.model) throw Error('Deep mode requires a model');
  return { seeds, mode, pairs, workers, epsilon, outDir, model: o.model ? path.resolve(o.model) : null };
}
// Main guard precedes loading any simulator; workers recheck the same complete registry.
function registry() { return require('./tune-huolong-weights').ALL_RESERVED_HOLDOUT_SEEDS; }
if (!isMainThread) assertSeeds(workerData.cfg.seeds, workerData.reserved, workerData.cfg.mode);
const fk = require('../games/huolong/ai/fast-kernel'), feat = require('../games/huolong/ai/nn-deep-features');
const net = require('../games/huolong/ai/nn-deep-net');
function collect(cfg, jobs, workerId) {
  const sim = require('./benchmark-sim'), rules = require('../games/huolong/rules');
  const oldFeat = cfg.mode === 'v2' ? require('../games/huolong/ai/nn-features') : null;
  const oldNet = cfg.mode === 'v2' ? require('../games/huolong/ai/nn-mlp') : null;
  const model = cfg.mode === 'deep' ? net.loadDeepModel(cfg.model) : oldNet.loadFrozenModelV2();
  if (!model) throw Error('Missing policy model');
  const scratch = net.createDeepScratch(), c = feat.createDeepFeatureScratch();
  const state = new Float32Array(224), action = new Float32Array(96), oldS = new Float32Array(136), oldA = new Float32Array(60);
  const oldH = new Float32Array(64), oldH1 = new Float32Array(64), oldH2 = new Float32Array(32);
  const moves = new Int32Array(12000), rows = new Float32Array(156 * 321), baseScores = new Float32Array(156), signs = new Int8Array(156);
  const recordBytes = Buffer.from(rows.buffer), counts = Array.from({ length: 4 }, () => new Uint8Array(54));
  const filename = path.join(cfg.outDir, 'shard_' + workerId + '.f32'), fd = fs.openSync(filename, 'wx');
  let samples = 0, games = 0, explored = 0, sumY = 0, sqY = 0; const start = Date.now();
  try {
    for (const { seed, pair } of jobs) {
      const deal = sim.generateDuplexDeal(pair, seed), meta = fk.createKernelMeta(deal.trumpSuit, deal.currentLevel);
      const bottom = fk.cardsToCounts(deal.bottomCards);
      for (let leg = 0; leg < 2; leg++) {
        const rng = sim.createSeededRng(sim.derivePairSeed(seed, pair) ^ Math.imul(leg + 1, 0x51ed270b));
        const hands = sim.SEAT_TURN_ORDER.map((_, s) => deal.hands[sim.SEAT_TURN_ORDER[(s + leg) & 3]].slice());
        for (let s = 0; s < 4; s++) fk.cardsToCounts(hands[s], counts[s]);
        c.playedCounts.fill(0); c.voids.fill(0); let leader = 0, dp = 0, nr = 0;
        const codes = new Int32Array(4);
        while (hands[0].length) {
          const plays = []; c.curCounts.fill(0); c.leadSuit = -1; c.leadLen = 0;
          c.winSeat = -1; c.winMain = 0; c.winType = 0; c.winPow = 0;
          for (let off = 0; off < 4; off++) {
            const seat = (leader + off) & 3, hand = hands[seat];
            c.myCounts = counts[seat]; c.mySeat = seat; c.dealerSeat = 0; c.handLen = hand.length;
            c.trickPos = off; c.curDefPts = dp; c.bottomCounts.fill(0); if (!seat) c.bottomCounts.set(bottom);
            feat.encodeDeepStateFromCounts(c, meta, state);
            const n = off ? fk.generateLegalFollowMoves(counts[seat], codes[0], meta, moves) : fk.generateLegalLeadMoves(counts[seat], meta, moves);
            if (!n || n > moves.length) throw Error('Legal enumeration failed');
            const explore = rng() < cfg.epsilon; let selected = 0;
            if (explore) { selected = Math.floor(rng() * n); explored++; }
            else if (n > 1) {
              let best = -Infinity;
              if (cfg.mode === 'deep') {
                net.precomputeDeepState(model, state, scratch);
                for (let k = 0; k < n; k++) {
                  feat.encodeDeepActionCode(moves[k], c, meta, action);
                  const q = net.scoreDeepAction(model, scratch.sProj, action, scratch);
                  if (!Number.isFinite(q)) throw Error('Nonfinite Q'); if (q > best) { best = q; selected = k; }
                }
              } else {
                oldFeat.encodeStateFromCounts(c.myCounts, c.playedCounts, c.voids, seat, 0, hand.length, dp, off,
                  plays.reduce((v, p) => v + p.cards.reduce((v, card) => v + rules.getCardScore(card.value), 0), 0), c.winnerIsPartner, meta, oldS);
                oldNet.precomputeStateHidden(model, oldS, oldH);
                const ctx = { trickPos: off, winMain: c.winMain, winType: c.winType, winPow: c.winPow, leadSuit: c.leadSuit };
                for (let k = 0; k < n; k++) {
                  oldFeat.encodeActionFromMoveCode(moves[k], ctx, meta, oldA);
                  const q = oldNet.scoreActionWithCache(model, oldH, oldA, oldH1, oldH2);
                  if (!Number.isFinite(q)) throw Error('Nonfinite teacher Q'); if (q > best) { best = q; selected = k; }
                }
              }
            }
            const code = moves[selected], cards = fk.moveCodeToCards(code, hand);
            const gs = { trumpSuit: deal.trumpSuit, currentLevel: deal.currentLevel, roundPlays: plays };
            const valid = rules.validatePlay(hand, cards.map(card => card.id), gs);
            if (!valid.ok) throw Error('Illegal policy move: ' + valid.error);
            feat.encodeDeepActionCode(code, c, meta, action);
            rows.set(state, nr * 321); rows.set(action, nr * 321 + 224); baseScores[nr] = dp; signs[nr] = seat & 1 ? 1 : -1; nr++;
            if (!off) { c.leadSuit = meta.effSuit[code & 63]; c.leadLen = fk.moveLen(code); }
            if (!off || feat.beats(code, c, meta)) { c.winSeat = seat; c.winMain = meta.isTrump[code & 63]; c.winType = fk.classifyMove(code, meta); c.winPow = feat.movePower(code, meta); }
            if (off) {
              let match = 0; for (const card of cards) if (meta.effSuit[fk.cardToId(card)] === c.leadSuit) match++;
              if (match < cards.length) c.voids[seat * 5 + c.leadSuit] = 1;
            }
            fk.applyMoveInPlace(counts[seat], code);
            for (const card of cards) { const id = fk.cardToId(card); c.playedCounts[id]++; c.curCounts[id]++; }
            const ids = new Set(cards.map(card => card.id)); hands[seat] = hand.filter(card => !ids.has(card.id));
            plays.push({ seat, position: sim.SEAT_TURN_ORDER[seat], cards }); codes[off] = code;
          }
          const resolved = fk.resolveTrickWinner(codes[0], codes[1], codes[2], codes[3], leader, meta);
          if ((resolved & 3) !== c.winSeat) throw Error('Public winner disagreement');
          leader = resolved & 3; if (leader & 1) dp += resolved >>> 2;
        }
        const final = dp + fk.computeBottomBonus(codes[0], bottom, !!(leader & 1), meta);
        if (final < 0 || final > 300 || hands.some(h => h.length)) throw Error('Invalid terminal state');
        for (let r = 0; r < nr; r++) { const y = signs[r] * (final - baseScores[r]) / 100; rows[r * 321 + 320] = y; sumY += y; sqY += y * y; }
        let written = 0; const size = nr * 321 * 4;
        while (written < size) written += fs.writeSync(fd, recordBytes, written, size - written);
        samples += nr; games++;
      }
    }
  } finally { fs.closeSync(fd); }
  return { workerId, samples, games, explored, sumY, sqY, bytes: samples * 321 * 4, seconds: (Date.now() - start) / 1000 };
}
async function main() {
  const cfg = options(process.argv.slice(2)), reserved = registry(); assertSeeds(cfg.seeds, reserved, cfg.mode);
  fs.mkdirSync(cfg.outDir, { recursive: true });
  if (fs.existsSync(path.join(cfg.outDir, 'manifest.json'))) throw Error('Refusing to overwrite an existing dataset');
  const tasks = Array.from({ length: cfg.workers }, () => []); let at = 0;
  for (const seed of cfg.seeds) for (let pair = 0; pair < cfg.pairs; pair++) tasks[at++ % cfg.workers].push({ seed, pair });
  const start = Date.now();
  console.log(JSON.stringify({ event: 'collect-start', ...cfg, reservedSeeds: reserved.length }));
  const results = await Promise.all(tasks.map((jobs, workerId) => new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { cfg, jobs, workerId, reserved: [...reserved] } });
    let result;
    w.on('message', m => { result = m; console.log(JSON.stringify({ event: 'shard', ...m })); });
    w.once('error', reject); w.once('exit', code => code || !result ? reject(Error('Collection worker failed ' + workerId)) : resolve(result));
  })));
  const manifest = { ...cfg, reservedSeeds: [...reserved], blockedSeeds: [...reserved, ...EXTRA],
    samples: results.reduce((v, r) => v + r.samples, 0), games: results.reduce((v, r) => v + r.games, 0),
    seconds: (Date.now() - start) / 1000, label: 'signed(finalDefPts-curDefPts)/100; settlement 1x bottom',
    policy: cfg.mode === 'v2' ? 'frozen NN_v2 raw-Q argmax over all legal moves' : 'DeepDMCNet raw-Q argmax over all legal moves; no heuristic or rollout', shards: results };
  fs.writeFileSync(path.join(cfg.outDir, 'manifest.json'), JSON.stringify(manifest) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ event: 'collect-done', samples: manifest.samples, games: manifest.games, seconds: manifest.seconds }));
}
if (!isMainThread) parentPort.postMessage(collect(workerData.cfg, workerData.jobs, workerData.workerId));
else if (require.main === module) main().catch(e => { console.error(e); process.exitCode = 1; });
module.exports = { GEN0, GEN1, VAL, EXTRA, assertSeeds, options };
