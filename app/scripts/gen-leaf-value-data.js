'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const DATA_ROOT = path.resolve('E:/huolong-ml-data/stage127');
const VAL_SEEDS = Object.freeze([20260799]);
const GA_SEEDS = Object.freeze(Array.from({ length: 14 }, (_, i) => 20260701 + i));
const GB_SEEDS = Object.freeze(Array.from({ length: 14 }, (_, i) => 20260801 + i));
const EXTRA_BLOCKED = Object.freeze([
  20261224, 20261225,
  20280101, 20280102, 20280103, 20280104,
  20270214, 20270215, 20270216, 20270217
]);

function checkSeedGuard(seeds, reserved, mode) {
  if (!Array.isArray(reserved) || new Set(reserved).size < 48) {
    throw Error('Incomplete ALL_RESERVED_HOLDOUT_SEEDS registry');
  }
  const blocked = new Set([...reserved, ...EXTRA_BLOCKED]);
  for (const s of [...VAL_SEEDS, ...GA_SEEDS, ...GB_SEEDS]) {
    if (blocked.has(s)) throw Error('Configured seed overlaps blocked registry: ' + s);
  }
  if (!seeds.length || new Set(seeds).size !== seeds.length) {
    throw Error('Seeds must be non-empty and unique');
  }
  for (const s of seeds) {
    if (!Number.isInteger(s) || blocked.has(s)) throw Error('Forbidden seed: ' + s);
  }
  if (seeds.includes(20260799) && (seeds.length !== 1 || mode !== 'deep126')) {
    throw Error('Validation seed 20260799 must run alone in deep126 mode');
  }
}

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] == null) throw Error('Expected --key value');
    a[argv[i].slice(2)] = argv[i + 1];
  }
  const cfg = {
    mode: a.mode || 'deep126',
    seeds: (a.seeds || '').split(',').filter(Boolean).map(Number),
    pairs: Number(a.pairs),
    epsilon: Number(a.epsilon ?? 0),
    workers: Number(a.workers ?? 14),
    maxThinkMs: Number(a['max-think-ms'] ?? 45),
    outDir: path.resolve(a['out-dir'] || '.')
  };
  if (!['deep126', 'v2'].includes(cfg.mode)) throw Error('Invalid mode');
  if (!Number.isInteger(cfg.pairs) || cfg.pairs < 1) throw Error('Invalid pairs');
  if (!(cfg.epsilon >= 0 && cfg.epsilon <= 1)) throw Error('Invalid epsilon');
  if (!Number.isInteger(cfg.workers) || cfg.workers < 1 || cfg.workers > 14) throw Error('Invalid workers');
  const rootPrefix = DATA_ROOT.toLowerCase() + path.sep;
  if (!cfg.outDir.toLowerCase().startsWith(rootPrefix)) {
    throw Error('Output must reside under ' + DATA_ROOT);
  }
  return cfg;
}

function rng(seed) {
  let x = seed >>> 0;
  return () => {
    x = (x + 0x6D2B79F5) >>> 0;
    let t = Math.imul(x ^ (x >>> 15), 1 | x);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function settleAuthoritative(deal, st, sim) {
  const { createSettlementHandlers } = require('../games/huolong/settlement');
  let event = null;
  const room = {
    players: sim.SEAT_TURN_ORDER.map((position, i) => ({ position, name: 'P' + i, isBot: true, hand: [] })),
    persistent: { scores: [0, 0], teamLevels: ['3', '3'] },
    gameState: {
      trumpSuit: deal.trumpSuit,
      currentLevel: deal.currentLevel,
      bottomCards: deal.bottomCards,
      bankerIndex: 0,
      idleScore: st.idleScore,
      currentTurn: sim.SEAT_TURN_ORDER.indexOf(st.lastWinnerPos)
    }
  };
  const handlers = createSettlementHandlers({
    GAME: 'huolong',
    userStore: {},
    broadcastToRoom: (_id, msg) => { event = msg; },
    broadcastRoomList() {},
    mapPlayersForClient: () => [],
    clearPlayTurnTimer() {},
    schedulePlayTurnTimer() {},
    executeAutoPlay() {}
  });
  handlers.endGame(room, 'stage127-leaf-data');
  if (!event || event.type !== 'gameEnd' || event.idleScore !== sim.finalizeDeal(deal, st).finalIdleScore) {
    throw Error('Authoritative settlement mismatch');
  }
  return event.idleScore;
}

function collectWorker(cfg, jobs, id) {
  const sim = require('./benchmark-sim');
  const bot = require('../games/huolong/bot');
  const rules = require('../games/huolong/rules');
  const fk = require('../games/huolong/ai/fast-kernel');
  const { extractLeafFeatures } = require('../games/huolong/ai/deep-leaf-value');

  const flags = sim.buildProductionEvalFlags({
    nnAdvisor: true,
    nnAdvisorV2: true,
    nnAdvisorV3: false,
    deepSearchEngine: cfg.mode === 'deep126'
  });

  const fd = fs.openSync(path.join(cfg.outDir, 'shard_' + id + '.f32'), 'wx');
  const moves = new Int32Array(12000);
  const feat = new Float32Array(112);
  const row = new Float32Array(113);
  const handCounts = Array.from({ length: 4 }, () => new Uint8Array(54));
  const bottomCounts = new Uint8Array(54);
  const start = Date.now();
  let samples = 0;
  let games = 0;

  try {
    for (const { seed, pair } of jobs) {
      const original = sim.generateDuplexDeal(pair, seed);
      for (let leg = 0; leg < 2; leg++) {
        const deal = {
          ...original,
          hands: Object.fromEntries(
            sim.SEAT_TURN_ORDER.map((p, s) => [p, original.hands[sim.SEAT_TURN_ORDER[(s + leg) & 3]]])
          )
        };
        const st = sim.createDealState(deal);
        const m = fk.createKernelMeta(deal.trumpSuit, deal.currentLevel);
        fk.cardsToCounts(deal.bottomCards, bottomCounts);
        const random = rng(sim.derivePairSeed(seed, pair) ^ Math.imul(leg + 1, 0x51ed270b));
        const pending = [];

        while (st.hands.top.length > 0) {
          const cardsLeft = st.hands.top.length;
          if (st.off === 0 && cardsLeft >= 1 && cardsLeft <= 37) {
            for (let s = 0; s < 4; s++) {
              fk.cardsToCounts(st.hands[sim.SEAT_TURN_ORDER[s]], handCounts[s]);
            }
            extractLeafFeatures({
              hands: handCounts,
              bottom: bottomCounts,
              declarerSeat: 0,
              leaderSeat: st.leaderIdx,
              curDefPts: st.idleScore,
              trumpSuit: deal.trumpSuit,
              trumpRank: deal.currentLevel,
              cardsLeft,
              meta: m
            }, feat);
            pending.push({ feat: new Float32Array(feat), curDefPts: st.idleScore });
          }

          const seat = (st.leaderIdx + st.off) & 3;
          const pos = sim.SEAT_TURN_ORDER[seat];
          const hand = st.hands[pos];
          const gs = sim.buildAlignedDecisionGs(deal, st, pos, seat, flags);
          gs.currentLevel = deal.currentLevel;
          gs.roundPlays = st.roundPlays;
          const player = { position: pos, seat, hand };

          let cards;
          if (cfg.epsilon > 0 && random() < cfg.epsilon) {
            const hc = fk.cardsToCounts(hand);
            const n = st.off
              ? fk.generateLegalFollowMoves(hc, fk.cardsToMoveCode(st.roundPlays[0].cards), m, moves)
              : fk.generateLegalLeadMoves(hc, m, moves);
            cards = fk.moveCodeToCards(moves[Math.floor(random() * n)], hand);
          } else {
            const hint = bot.getHintCards(player, gs, {
              isVip: true,
              algoVersion: 'v5',
              aiFlags: flags,
              worldCount: 8,
              maxThinkMs: cfg.maxThinkMs
            });
            const picked = new Set(hint.cardIds);
            cards = hand.filter(c => picked.has(c.id));
          }
          const valid = rules.validatePlay(hand, cards.map(c => c.id), gs);
          if (!valid.ok) throw Error('Illegal move: ' + valid.error);
          sim.applyDuplexPlay(deal, st, seat, pos, cards);
        }

        const finalDefPts = settleAuthoritative(deal, st, sim);
        for (let i = 0; i < pending.length; i++) {
          const item = pending[i];
          row.set(item.feat, 0);
          row[112] = (finalDefPts - item.curDefPts) / 100.0;
          const buf = Buffer.from(row.buffer);
          let off = 0;
          while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
          samples++;
        }
        games++;
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  return { id, samples, games, seconds: (Date.now() - start) / 1000 };
}

async function main() {
  const cfg = parseArgs(process.argv.slice(2));
  const reserved = require('./tune-huolong-weights').ALL_RESERVED_HOLDOUT_SEEDS;
  checkSeedGuard(cfg.seeds, reserved, cfg.mode);
  fs.mkdirSync(cfg.outDir, { recursive: true });

  const tasks = Array.from({ length: cfg.workers }, () => []);
  let at = 0;
  for (const seed of cfg.seeds) {
    for (let pair = 0; pair < cfg.pairs; pair++) {
      tasks[at++ % cfg.workers].push({ seed, pair });
    }
  }
  const start = Date.now();
  console.log(JSON.stringify({ event: 'start', mode: cfg.mode, seeds: cfg.seeds.length, pairs: cfg.pairs, workers: cfg.workers, outDir: cfg.outDir }));
  const shards = await Promise.all(tasks.map((jobs, id) => new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { cfg, jobs, id, reserved: [...reserved] } });
    let result = null;
    w.on('message', r => { result = r; console.log(JSON.stringify(r)); });
    w.on('error', reject);
    w.on('exit', code => (code || !result) ? reject(Error('Worker failed: ' + id)) : resolve(result));
  })));
  const manifest = {
    mode: cfg.mode,
    seeds: cfg.seeds,
    pairs: cfg.pairs,
    epsilon: cfg.epsilon,
    workers: cfg.workers,
    width: 113,
    reservedSeeds: [...reserved],
    blockedSeeds: [...reserved, ...EXTRA_BLOCKED],
    samples: shards.reduce((a, b) => a + b.samples, 0),
    games: shards.reduce((a, b) => a + b.games, 0),
    seconds: (Date.now() - start) / 1000,
    shards
  };
  fs.writeFileSync(path.join(cfg.outDir, 'manifest.json'), JSON.stringify(manifest) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ event: 'done', samples: manifest.samples, games: manifest.games, seconds: manifest.seconds }));
}

if (!isMainThread) {
  checkSeedGuard(workerData.cfg.seeds, workerData.reserved, workerData.cfg.mode);
  parentPort.postMessage(collectWorker(workerData.cfg, workerData.jobs, workerData.id));
} else if (require.main === module) {
  main().catch(e => { console.error(e); process.exitCode = 1; });
}

module.exports = { checkSeedGuard, VAL_SEEDS, GA_SEEDS, GB_SEEDS, EXTRA_BLOCKED };
