// Stage 119 Wave 1A: Offline v5-vs-v5 self-play ridge regression trainer for 18-dim rollout leaf value model
'use strict';

const fs = require('fs');
const path = require('path');
const sim = require('./benchmark-sim');
const fk = require('../games/huolong/ai/fast-kernel');
const { ALL_RESERVED_HOLDOUT_SEEDS } = require('./tune-huolong-weights');
const { LEAF_VALUE_CONFIG, extractLeafFeatures, solveRidge } = require('../games/huolong/ai/rollout-leaf-value');
const { buildProductionEvalFlags } = sim;

const FORBIDDEN_SEEDS = new Set([
  ...ALL_RESERVED_HOLDOUT_SEEDS,
  20261224, 20261225,
  20270125, 20270126
]);

const TRAIN_SEEDS = [20260101, 20260102, 20260103, 20260104];
const VAL_SEEDS = [20260105];
const PAIRS_PER_SEED = 40;
const F = 18;
const MODEL_PATH = path.join(__dirname, '../games/huolong/ai/rollout-leaf-value.js');

function checkSeedIsolation(seeds) {
  for (const s of seeds) {
    if (FORBIDDEN_SEEDS.has(s)) {
      console.error(`FATAL: seed ${s} collides with forbidden holdout/dev seed set!`);
      process.exit(1);
    }
  }
}

function collectSeedSamples(seed, pairs, onSample) {
  const cfg = {
    newAlgo: 'v5',
    baseAlgo: 'v5',
    newFlags: buildProductionEvalFlags(),
    baseFlags: buildProductionEvalFlags()
  };
  const { generateDuplexDeal } = sim;
  const bot = require('../games/huolong/bot');
  const rules = require('../games/huolong/rules');
  const POS = ['top', 'left', 'bottom', 'right'];

  for (let p = 0; p < pairs; p++) {
    const deal = generateDuplexDeal(p, seed);
    for (let leg = 0; leg < 2; leg++) {
      // Leg 0: seat 0 is banker; Leg 1: swap hands symmetrically (same deal, rotate by 1)
      const hands = [0, 1, 2, 3].map(s => (deal.hands[POS[(s + leg) % 4]] || []).map(c => ({ ...c })));
      const bottom = (deal.bottomCards || []).map(c => ({ ...c }));
      const trumpSuit = deal.trumpSuit;
      const levelRank = deal.currentLevel;
      const meta = fk.createKernelMeta(trumpSuit, levelRank);
      const bankerSeat = 0;
      const declarerSide = 0;
      const playedHistory = [];
      let curLeader = bankerSeat;
      let curDefPts = 0;
      const snaps = [];

      while (hands[0].length > 0) {
        const roundPlays = [];
        for (let off = 0; off < 4; off++) {
          const seat = (curLeader + off) % 4;
          const pos = POS[seat];
          const hand = hands[seat];
          const gs = {
            trumpSuit,
            currentLevel: levelRank,
            bankerPosition: POS[bankerSeat],
            playedHistory,
            roundPlays,
            idleScore: curDefPts,
            bottomCards: seat === bankerSeat ? bottom : null,
            visibleBottomCards: seat === bankerSeat ? bottom : null,
            handCounts: {
              top: hands[0].length, left: hands[1].length,
              bottom: hands[2].length, right: hands[3].length
            }
          };
          const res = bot.getHintCards({ position: pos, seat, hand }, gs, {
            isVip: true,
            algoVersion: 'v5',
            aiFlags: cfg.newFlags,
            worldCount: 8,
            maxThinkMs: 120
          });
          const pickIds = new Set((res && res.cardIds) || []);
          let played = hand.filter(c => pickIds.has(c.id));
          if (!played.length) played = hand.slice(0, roundPlays.length ? roundPlays[0].cards.length : 1);
          const remIds = new Set(played.map(c => c.id));
          hands[seat] = hand.filter(c => !remIds.has(c.id));
          roundPlays.push({ position: pos, seat, cards: played });
        }
        const m0 = fk.cardsToMoveCode(roundPlays[0].cards);
        const m1 = fk.cardsToMoveCode(roundPlays[1].cards);
        const m2 = fk.cardsToMoveCode(roundPlays[2].cards);
        const m3 = fk.cardsToMoveCode(roundPlays[3].cards);
        const wr = fk.resolveTrickWinner(m0, m1, m2, m3, curLeader, meta);
        const winner = wr & 3;
        const pts = wr >>> 2;
        const winIsDef = (winner & 1) === 1;
        if (winIsDef) curDefPts += pts;
        playedHistory.push({ leader: curLeader, plays: roundPlays, cards: roundPlays.flatMap(rp => rp.cards) });
        curLeader = winner;

        const remCards = hands[0].length;
        if (remCards >= 2 && remCards <= 35) {
          const sHands = [
            fk.cardsToCounts(hands[0]), fk.cardsToCounts(hands[1]),
            fk.cardsToCounts(hands[2]), fk.cardsToCounts(hands[3])
          ];
          const wBot = fk.cardsToCounts(bottom);
          const feat = new Float64Array(F);
          const cap = extractLeafFeatures(sHands, wBot, curLeader, remCards, declarerSide, meta, feat);
          // Count side aces diff for Old3Term baseline
          let defSideAce = 0, decSideAce = 0;
          for (let s = 0; s < 4; s++) {
            const h = sHands[s];
            const isDef = (s & 1) === 1;
            for (let suit = 0; suit < 4; suit++) {
              const id = suit * 13 + 12;
              if (!meta.isTrump[id] && h[id]) {
                if (isDef) defSideAce += h[id]; else decSideAce += h[id];
              }
            }
          }
          snaps.push({ feat, cap, defPtsAt: curDefPts, sideAceDiff: defSideAce - decSideAce });
        }

        if (remCards === 0) {
          const botScore = bottom.reduce((s, c) => s + (rules.getCardScore ? rules.getCardScore(c.value) : 0), 0);
          const finalDefPts = curDefPts + (winIsDef ? botScore : 0);
          for (const sn of snaps) {
            onSample(sn.feat, sn.cap, finalDefPts - sn.defPtsAt, sn.sideAceDiff);
          }
        }
      }
    }
  }
}

function main() {
  checkSeedIsolation([...TRAIN_SEEDS, ...VAL_SEEDS]);
  const xtx = new Float64Array(F * F);
  const xty = new Float64Array(F);
  let trainSamples = 0;

  for (const seed of TRAIN_SEEDS) {
    collectSeedSamples(seed, PAIRS_PER_SEED, (feat, _cap, y) => {
      trainSamples++;
      for (let i = 0; i < F; i++) {
        const fi = feat[i];
        xty[i] += fi * y;
        for (let j = 0; j < F; j++) xtx[i * F + j] += fi * feat[j];
      }
    });
  }

  const weights = solveRidge(xtx, xty, F, LEAF_VALUE_CONFIG.ridgeLambda);

  let valSamples = 0, sumY = 0, sumY2 = 0;
  let sqNaive = 0, sqOld = 0, sqLearned = 0;
  for (const seed of VAL_SEEDS) {
    collectSeedSamples(seed, PAIRS_PER_SEED, (feat, cap, y, sideAceDiff) => {
      valSamples++;
      sumY += y;
      sumY2 += y * y;
      const pNaive = 0.5 * cap;
      const pOldRaw = 0.5 * cap + (3.5 * feat[4] + 1.2 * feat[5] + 1.0 * sideAceDiff);
      const pOld = pOldRaw < 0 ? 0 : (pOldRaw > cap ? cap : pOldRaw);
      let pL = 0;
      for (let i = 0; i < F; i++) pL += weights[i] * feat[i];
      pL = pL < 0 ? 0 : (pL > cap ? cap : pL);
      const eN = pNaive - y, eO = pOld - y, eL = pL - y;
      sqNaive += eN * eN; sqOld += eO * eO; sqLearned += eL * eL;
    });
  }

  const rmseNaive = Math.sqrt(sqNaive / valSamples);
  const rmseOld = Math.sqrt(sqOld / valSamples);
  const rmseLearned = Math.sqrt(sqLearned / valSamples);
  const meanY = sumY / valSamples;
  const sst = sumY2 - valSamples * meanY * meanY;
  const r2 = sst > 0 ? 1 - (sqLearned / sst) : 0;

  const summary = {
    trainSamples,
    valSamples,
    valRmseNaive: +rmseNaive.toFixed(4),
    valRmseOld3Term: +rmseOld.toFixed(4),
    valRmseLearned: +rmseLearned.toFixed(4),
    valR2: +r2.toFixed(4),
    weights: weights.map(w => +w.toFixed(6))
  };
  console.log(JSON.stringify(summary, null, 2));

  if (trainSamples < 8000 || valSamples < 2000) {
    console.error('FATAL: insufficient samples'); process.exit(1);
  }
  if (!(rmseLearned < rmseOld && rmseLearned < rmseNaive && r2 > 0.35)) {
    console.error('FATAL: learned model did not beat baselines or R2 <= 0.35'); process.exit(1);
  }

  // Persist learned weights & metrics into rollout-leaf-value.js (pure LF)
  let src = fs.readFileSync(MODEL_PATH, 'utf8');
  src = src
    .replace(/trainSamples:\s*[\d.]+,/, `trainSamples: ${trainSamples},`)
    .replace(/valSamples:\s*[\d.]+,/, `valSamples: ${valSamples},`)
    .replace(/valRmseBaseline:\s*[\d.]+,/, `valRmseBaseline: ${+rmseOld.toFixed(4)},`)
    .replace(/valRmseLearned:\s*[\d.]+,/, `valRmseLearned: ${+rmseLearned.toFixed(4)},`)
    .replace(/valR2:\s*[\d.-]+/, `valR2: ${+r2.toFixed(4)}`)
    .replace(
      /const LEAF_WEIGHTS = Object\.freeze\(\[[\s\S]*?\]\);/,
      `const LEAF_WEIGHTS = Object.freeze([\n  ${summary.weights.slice(0, 9).join(', ')},\n  ${summary.weights.slice(9).join(', ')}\n]);`
    );
  fs.writeFileSync(MODEL_PATH, src.replace(/\r\n/g, '\n'), 'utf8');
  console.log('Persisted learned weights into', MODEL_PATH);
}

if (require.main === module) main();
module.exports = { checkSeedIsolation };
