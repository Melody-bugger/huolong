'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const DATA_ROOT = path.resolve('E:/huolong-ml-data/stage131');
const VAL_SEEDS = Object.freeze([20260999]);
const TRAIN_SEEDS = Object.freeze(Array.from({ length: 28 }, (_, i) => 20260901 + i));
const EXTRA_BLOCKED = Object.freeze([
  20261224, 20261225,
  20280101, 20280102, 20280103, 20280104,
  20270305, 20270306, 20270307, 20270308
]);

function checkSeedGuard(seeds, reserved) {
  if (!Array.isArray(reserved) || new Set(reserved).size < 64) throw Error('Incomplete 64-seed registry');
  const blocked = new Set([...reserved, ...EXTRA_BLOCKED]);
  if (!seeds.length || new Set(seeds).size !== seeds.length) throw Error('Seeds must be non-empty and unique');
  for (const s of seeds) if (!Number.isInteger(s) || blocked.has(s) || (s >= 20260101 && s <= 20260814)) throw Error('Forbidden seed: ' + s);
  if (seeds.includes(20260999) && seeds.length !== 1) throw Error('Validation seed 20260999 must run alone');
}

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 2) { if (!argv[i].startsWith('--') || argv[i + 1] == null) throw Error('Expected --key value'); a[argv[i].slice(2)] = argv[i + 1]; }
  const cfg = { seeds: (a.seeds || '').split(',').filter(Boolean).map(Number), pairs: Number(a.pairs), epsilon: Number(a.epsilon ?? 0), worlds: Number(a.worlds ?? 32), workers: Number(a.workers ?? 14), outDir: path.resolve(a['out-dir'] || '.') };
  if (!Number.isInteger(cfg.pairs) || cfg.pairs < 1 || !(cfg.epsilon >= 0 && cfg.epsilon <= 1) || cfg.worlds !== 32 || !Number.isInteger(cfg.workers) || cfg.workers < 1 || cfg.workers > 14) throw Error('Invalid options');
  if (!cfg.outDir.toLowerCase().startsWith(DATA_ROOT.toLowerCase() + path.sep)) throw Error('Output must reside under ' + DATA_ROOT);
  if (cfg.seeds.includes(20260999) && cfg.epsilon !== 0) throw Error('Validation seed requires epsilon=0');
  return cfg;
}

function rng(s) { let x = s >>> 0; return () => { x = (x + 0x6D2B79F5) >>> 0; let t = Math.imul(x ^ (x >>> 15), 1 | x); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function randomMove(h, lead, m, r, buf, ids) {
  if (!lead) { const n = fk.generateLegalLeadMoves(h, m, buf); return buf[Math.floor(r() * n)]; }
  const n = fk.moveLen(lead), s = m.effSuit[lead & 63]; let match = 0;
  for (let i = 0; i < 54; i++) if (m.effSuit[i] === s) match += h[i];
  const req = Math.min(n, match);
  for (let k = 0; k < n; k++) {
    const want = k < req; let tot = 0;
    for (let i = 0; i < 54; i++) if ((m.effSuit[i] === s) === want) tot += h[i];
    let p = Math.floor(r() * tot), id = -1;
    for (let i = 0; i < 54; i++) if ((m.effSuit[i] === s) === want) { p -= h[i]; if (p < 0) { id = i; break; } }
    if (id < 0) throw Error('No legal follow');
    ids[k] = id; h[id]--;
  }
  for (let k = 0; k < n; k++) h[ids[k]]++;
  return n === 1 ? fk.encodeMove1(ids[0]) : n === 2 ? fk.encodeMove2(ids[0], ids[1]) : fk.encodeMove3(ids[0], ids[1], ids[2]);
}

if (!isMainThread) checkSeedGuard(workerData.cfg.seeds, workerData.reserved);
const fk = require('../games/huolong/ai/fast-kernel');
const feat = require('../games/huolong/ai/nn-deep-features');
const { buildSoftBeliefProfile, computeCardSeatWeight } = require('../games/huolong/ai/soft-belief');

function sampleWorldSoft(ctx, m, gs, belief, need, pool, total, profile, rnd, wh, wb, rem, parent, disp, queue, wts) {
  const allowed = (s, id) => s === 4 || !ctx.voids[s * 5 + m.effSuit[id]];
  const at = s => s === 4 ? wb : wh[s];
  for (let s = 0; s < 4; s++) wh[s].fill(0);
  wh[ctx.mySeat].set(ctx.myCounts);
  wb.set(ctx.bottomCounts);
  rem.set(need);
  for (let i = total - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)), v = pool[i]; pool[i] = pool[j]; pool[j] = v; }
  for (let i = 0; i < total; i++) {
    const id = pool[i], su = m.effSuit[id];
    let sum = 0;
    for (let s = 0; s < 5; s++) {
      wts[s] = (!rem[s] || !allowed(s, id)) ? 0 : rem[s] * (s === 4 ? 1 : computeCardSeatWeight(profile, s, id, su, m.power[id], false));
      sum += wts[s];
    }
    if (!(sum > 0)) {
      parent.fill(-1); let hd = 0, tl = 0, fd = -1;
      for (let s = 0; s < 5; s++) if (need[s] && allowed(s, id)) { parent[s] = -2; queue[tl++] = s; }
      while (hd < tl && fd < 0) {
        const f = queue[hd++], h = at(f);
        for (let t = 0; t < 5 && fd < 0; t++) if (need[t] && parent[t] === -1) {
          for (let cid = 0; cid < 54; cid++) if (h[cid] && allowed(t, cid)) {
            parent[t] = f; disp[t] = cid; queue[tl++] = t;
            if (rem[t]) fd = t;
            break;
          }
        }
      }
      if (fd < 0) throw Error('Infeasible public constraints');
      rem[fd]--;
      while (parent[fd] !== -2) { const f = parent[fd], cid = disp[fd]; at(f)[cid]--; at(fd)[cid]++; fd = f; }
      at(fd)[id]++;
      continue;
    }
    let pick = rnd() * sum, tgt = -1;
    for (let s = 0; s < 5; s++) if (wts[s] > 0) { tgt = s; pick -= wts[s]; if (pick < 0) break; }
    at(tgt)[id]++; rem[tgt]--;
  }
}

function teacherFull39(cfg, gs, ctx, belief, m, codes, seed) {
  const K = codes.length, pool = new Uint8Array(162), need = new Int16Array(5);
  let total = 0;
  for (let id = 0; id < 54; id++) {
    const u = 3 - ctx.myCounts[id] - ctx.playedCounts[id] - ctx.bottomCounts[id];
    if (u < 0) throw Error('Public card accounting error');
    for (let j = 0; j < u; j++) pool[total++] = id;
  }
  const active = pool.subarray(0, total);
  for (let s = 0; s < 4; s++) need[s] = s === ctx.mySeat ? 0 : gs.seatHandCounts[['top', 'left', 'bottom', 'right'][s]];
  need[4] = ctx.mySeat === ctx.dealerSeat ? 0 : 6;
  if (need.reduce((a, b) => a + b, 0) !== total) throw Error('Public counts mismatch');
  const profile = { ...buildSoftBeliefProfile(gs, ctx.mySeat, belief, m.trumpSuit, m.levelRank), strength: 0.80 };
  const wh = Array.from({ length: 4 }, () => new Uint8Array(54)), sh = wh.map(() => new Uint8Array(54));
  const wb = new Uint8Array(54), rem = new Int16Array(5), lens = new Int16Array(4), tm = new Int32Array(4);
  const buf = new Int32Array(162), ids = new Int16Array(3), sums = new Float64Array(K);
  const parent = new Int8Array(5), disp = new Int16Array(5), queue = new Int8Array(5), wts = new Float64Array(5);
  const prior = gs.roundPlays.map(p => fk.cardsToMoveCode(p.cards));
  const leader = prior.length ? gs.roundPlays[0].seat : ctx.mySeat;
  const random = rng(seed);

  for (let w = 0; w < cfg.worlds; w++) {
    sampleWorldSoft(ctx, m, gs, belief, need, active, total, profile, random, wh, wb, rem, parent, disp, queue, wts);
    const rolloutSeed = Math.floor(random() * 4294967296);
    for (let k = 0; k < K; k++) {
      const rr = rng(rolloutSeed);
      for (let s = 0; s < 4; s++) { sh[s].set(wh[s]); lens[s] = s === ctx.mySeat ? ctx.handLen : need[s]; }
      for (let i = 0; i < prior.length; i++) tm[i] = prior[i];
      tm[prior.length] = codes[k];
      fk.applyMoveInPlace(sh[ctx.mySeat], codes[k]);
      lens[ctx.mySeat] -= fk.moveLen(codes[k]);
      for (let off = prior.length + 1; off < 4; off++) {
        const s = (leader + off) & 3, code = randomMove(sh[s], tm[0], m, rr, buf, ids);
        tm[off] = code; fk.applyMoveInPlace(sh[s], code); lens[s] -= fk.moveLen(code);
      }
      let res = fk.resolveTrickWinner(tm[0], tm[1], tm[2], tm[3], leader, m), win = res & 3;
      let dp = (win & 1) !== (ctx.dealerSeat & 1) ? res >>> 2 : 0, lastL = leader;
      while (lens[win] > 0) {
        lastL = win;
        for (let off = 0; off < 4; off++) {
          const s = (lastL + off) & 3, code = randomMove(sh[s], off ? tm[0] : 0, m, rr, buf, ids);
          tm[off] = code; fk.applyMoveInPlace(sh[s], code); lens[s] -= fk.moveLen(code);
        }
        res = fk.resolveTrickWinner(tm[0], tm[1], tm[2], tm[3], lastL, m); win = res & 3;
        if ((win & 1) !== (ctx.dealerSeat & 1)) dp += res >>> 2;
      }
      dp += fk.computeBottomBonus(tm[(win - lastL) & 3], wb, (win & 1) !== (ctx.dealerSeat & 1), m);
      sums[k] += ((ctx.mySeat & 1) !== (ctx.dealerSeat & 1) ? 1 : -1) * dp;
    }
  }
  let mean = 0; for (let k = 0; k < K; k++) { sums[k] /= cfg.worlds; mean += sums[k] / K; }
  let am = 0; for (let k = 0; k < K; k++) { sums[k] = Math.max(-3.0, Math.min(3.0, (sums[k] - mean) / 20.0)); am += sums[k] / K; }
  for (let k = 0; k < K; k++) sums[k] -= am;
  return sums;
}

function settleAuth(deal, st, sim) {
  const { createSettlementHandlers } = require('../games/huolong/settlement');
  let event = null;
  const room = { players: sim.SEAT_TURN_ORDER.map((position, i) => ({ position, name: 'P' + i, isBot: true, hand: [] })), persistent: { scores: [0, 0], teamLevels: ['3', '3'] }, gameState: { trumpSuit: deal.trumpSuit, currentLevel: deal.currentLevel, bottomCards: deal.bottomCards, bankerIndex: 0, idleScore: st.idleScore, currentTurn: sim.SEAT_TURN_ORDER.indexOf(st.lastWinnerPos) } };
  createSettlementHandlers({ GAME: 'huolong', userStore: {}, broadcastToRoom: (_id, msg) => { event = msg; }, broadcastRoomList() {}, mapPlayersForClient: () => [], clearPlayTurnTimer() {}, schedulePlayTurnTimer() {}, executeAutoPlay() {} }).endGame(room, 'stage131-prior');
  if (!event || event.type !== 'gameEnd' || event.idleScore !== sim.finalizeDeal(deal, st).finalIdleScore) throw Error('Authoritative settlement mismatch');
  return event.idleScore;
}

function collectWorker(cfg, jobs, id) {
  const sim = require('./benchmark-sim'), bot = require('../games/huolong/bot'), rules = require('../games/huolong/rules');
  const { buildPublicMemory } = require('../games/huolong/ai/follow-strategy');
  const { generateCandidates } = require('../games/huolong/ai/lead-strategy');
  const flags = sim.buildProductionEvalFlags({ deepSearchV2: true });
  const fd = fs.openSync(path.join(cfg.outDir, 'shard_' + id + '.f32'), 'wx');
  const moves = new Int32Array(12000), row = new Float32Array(1403), state = new Float32Array(224), action = new Float32Array(96);
  const start = Date.now(); let samples = 0, games = 0, leadRows = 0, followRows = 0;

  try {
    for (const { seed, pair } of jobs) {
      const original = sim.generateDuplexDeal(pair, seed);
      for (let leg = 0; leg < 2; leg++) {
        const deal = { ...original, hands: Object.fromEntries(sim.SEAT_TURN_ORDER.map((p, s) => [p, original.hands[sim.SEAT_TURN_ORDER[(s + leg) & 3]]])) };
        const st = sim.createDealState(deal), m = fk.createKernelMeta(deal.trumpSuit, deal.currentLevel);
        const random = rng(sim.derivePairSeed(seed, pair) ^ Math.imul(leg + 1, 0x51ed270b));
        const rows = [], basePts = [], signs = [];
        while (st.hands.top.length > 0) {
          const seat = (st.leaderIdx + st.off) & 3, pos = sim.SEAT_TURN_ORDER[seat], hand = st.hands[pos];
          const gs = sim.buildAlignedDecisionGs(deal, st, pos, seat, flags);
          gs.currentLevel = deal.currentLevel; gs.roundPlays = st.roundPlays;
          gs.visibleBottomCards = seat === 0 ? deal.bottomCards : null;
          Object.defineProperty(gs, 'hands', { get() { throw Error('Hidden hand read'); } });
          Object.defineProperty(gs, 'bottom', { get() { if (seat !== 0) throw Error('Hidden bottom read'); return deal.bottomCards; } });
          const player = { position: pos, seat, hand }, memory = buildPublicMemory(player, gs);
          const ctx = feat.encodeDeepState(gs, seat, hand, memory, m, state);
          const hc = fk.cardsToCounts(hand);
          const n = st.off ? fk.generateLegalFollowMoves(hc, fk.cardsToMoveCode(st.roundPlays[0].cards), m, moves) : fk.generateLegalLeadMoves(hc, m, moves);
          const hint = bot.getHintCards(player, gs, { isVip: true, algoVersion: 'v5', aiFlags: flags, worldCount: 8, maxThinkMs: 75 });
          const picked = new Set(hint.cardIds);
          let cards = hand.filter(x => picked.has(x.id));
          if (cfg.epsilon > 0 && random() < cfg.epsilon) cards = fk.moveCodeToCards(moves[Math.floor(random() * n)], hand);
          const valid = rules.validatePlay(hand, cards.map(x => x.id), gs);
          if (!valid.ok) throw Error(valid.error);
          const played = fk.cardsToMoveCode(cards), isLead = st.off === 0;
          const take = isLead || random() < 0.60;
          if (hand.length >= 4 && n >= 2 && take) {
            const cands = [played], seen = new Set(cands), ranked = generateCandidates(player, gs, memory, 'v5') || [];
            const add = code => { if (code && !seen.has(code) && cands.length < 12 && (!st.off || fk.isLegalFollowMove(hc, fk.cardsToMoveCode(st.roundPlays[0].cards), code, m))) { seen.add(code); cands.push(code); } };
            for (const cand of ranked.slice(0, 6)) add(fk.cardsToMoveCode(cand.cards));
            const order = Array.from(moves.subarray(0, n));
            for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
            for (const code of order) add(code);
            const adv = teacherFull39(cfg, gs, ctx, memory, m, cands, sim.derivePairSeed(seed, pair) ^ Math.imul(rows.length + 1, 0x9e3779b1) ^ leg);
            row.fill(0); row.set(state);
            for (let k = 0; k < cands.length; k++) { feat.encodeDeepActionCode(cands[k], ctx, m, action); row.set(action, 224 + k * 96); row[1376 + k] = adv[k]; row[1388 + k] = 1; }
            row[1400] = 0; row[1402] = isLead ? 1 : 0;
            rows.push(new Float32Array(row)); basePts.push(st.idleScore); signs.push((seat & 1) ? 1 : -1);
            if (isLead) leadRows++; else followRows++;
          }
          sim.applyDuplexPlay(deal, st, seat, pos, cards);
        }
        const finalDef = settleAuth(deal, st, sim);
        for (let i = 0; i < rows.length; i++) {
          rows[i][1401] = signs[i] * (finalDef - basePts[i]) / 100.0;
          const b = Buffer.from(rows[i].buffer); let off = 0;
          while (off < b.length) off += fs.writeSync(fd, b, off, b.length - off);
          samples++;
        }
        games++;
      }
    }
  } finally { fs.closeSync(fd); }
  return { id, samples, games, leadRows, followRows, seconds: (Date.now() - start) / 1000 };
}

async function main() {
  const cfg = parseArgs(process.argv.slice(2));
  const reserved = require('./tune-huolong-weights').ALL_RESERVED_HOLDOUT_SEEDS;
  checkSeedGuard(cfg.seeds, reserved);
  fs.mkdirSync(cfg.outDir, { recursive: true });
  const tasks = Array.from({ length: cfg.workers }, () => []); let at = 0;
  for (const seed of cfg.seeds) for (let pair = 0; pair < cfg.pairs; pair++) tasks[at++ % cfg.workers].push({ seed, pair });
  const start = Date.now();
  console.log(JSON.stringify({ event: 'start', seeds: cfg.seeds.length, pairs: cfg.pairs, epsilon: cfg.epsilon, worlds: cfg.worlds, workers: cfg.workers, outDir: cfg.outDir }));
  const shards = await Promise.all(tasks.map((jobs, id) => new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { cfg, jobs, id, reserved: [...reserved] } });
    let result = null;
    w.on('message', r => { result = r; console.log(JSON.stringify(r)); });
    w.on('error', reject);
    w.on('exit', code => (code || !result) ? reject(Error('Worker failed ' + id)) : resolve(result));
  })));
  const manifest = {
    ...cfg, reservedSeeds: [...reserved], blockedSeeds: [...reserved, ...EXTRA_BLOCKED],
    width: 1403, analyticWeight: 0, rolloutPolicy: 'uniform random legal moves full-39 1x bottom',
    samples: shards.reduce((a, b) => a + b.samples, 0), games: shards.reduce((a, b) => a + b.games, 0),
    leadRows: shards.reduce((a, b) => a + b.leadRows, 0), followRows: shards.reduce((a, b) => a + b.followRows, 0),
    seconds: (Date.now() - start) / 1000, shards
  };
  fs.writeFileSync(path.join(cfg.outDir, 'manifest.json'), JSON.stringify(manifest) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ event: 'done', samples: manifest.samples, games: manifest.games, leadRows: manifest.leadRows, followRows: manifest.followRows, seconds: manifest.seconds }));
}

if (!isMainThread) parentPort.postMessage(collectWorker(workerData.cfg, workerData.jobs, workerData.id));
else if (require.main === module) main().catch(e => { console.error(e); process.exitCode = 1; });

module.exports = { checkSeedGuard, VAL_SEEDS, TRAIN_SEEDS, EXTRA_BLOCKED };
