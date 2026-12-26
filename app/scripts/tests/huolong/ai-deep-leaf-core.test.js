'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');

const base = path.resolve(__dirname, '../../../games/huolong');
const fk = require(path.join(base, 'ai/fast-kernel'));
const leaf = require(path.join(base, 'ai/deep-leaf-value'));
const engine = require(path.join(base, 'ai/deep-search-engine'));
const sim = require('../../benchmark-sim');
const POS = ['top', 'left', 'bottom', 'right'];

function makeFixture(targetCards, pair = 0) {
  const deal = sim.generateDuplexDeal(pair, 20261224);
  const st = sim.createDealState(deal);
  const m = fk.createKernelMeta(deal.trumpSuit, deal.currentLevel);
  const random = sim.createSeededRng(31 + pair);
  const buf = new Int32Array(12000);
  while (st.hands.top.length > targetCards || st.off) {
    const seat = (st.leaderIdx + st.off) & 3;
    const pos = POS[seat];
    const hand = st.hands[pos];
    const hc = fk.cardsToCounts(hand);
    const num = st.off
      ? fk.generateLegalFollowMoves(hc, fk.cardsToMoveCode(st.roundPlays[0].cards), m, buf)
      : fk.generateLegalLeadMoves(hc, m, buf);
    const singles = Array.from(buf.subarray(0, num)).filter(c => fk.moveLen(c) === 1);
    const code = singles[Math.floor(random() * singles.length)];
    sim.applyDuplexPlay(deal, st, seat, pos, fk.moveCodeToCards(code, hand));
  }
  const mySeat = st.leaderIdx;
  const hand = st.hands[POS[mySeat]];
  const gs = sim.buildAlignedDecisionGs(deal, st, POS[mySeat], mySeat, sim.buildProductionEvalFlags());
  gs.currentLevel = deal.currentLevel;
  gs.roundPlays = st.roundPlays;
  const count = fk.generateLegalLeadMoves(fk.cardsToCounts(hand), m, buf);
  const candidates = Array.from(buf.subarray(0, Math.min(8, count))).map(c => fk.moveCodeToCards(c, hand));
  return {
    gs,
    mySeat,
    hand,
    candidates,
    baseScores: new Float64Array(candidates.length),
    meta: m,
    maxThinkMs: 99999,
    config: { earlyExitGapPts: 1e9, stage1Tricks: 2, midTricks: 2, stage1Worlds: 4, stage2Worlds: 8 }
  };
}

function run(test) {
  const binPath = path.join(base, 'ai/nn-leaf-v1.bin');
  const metaPath = path.join(base, 'ai/nn-leaf-v1.meta.json');

  test('PyTorch vs JS 5-sample parity < 2e-3', () => {
    const model = leaf.loadLeafModel(binPath);
    assert.ok(model, 'model should load');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.strictEqual(meta.paritySamples.length, 5);
    const scratch = leaf.createLeafScratch();
    let maxDiff = 0;
    for (const sample of meta.paritySamples) {
      scratch.feat.set(sample.feat);
      const jsPred = leaf.evaluateLeafState(model, scratch.feat, scratch);
      const diff = Math.abs(jsPred - sample.pred);
      if (diff > maxDiff) maxDiff = diff;
    }
    console.log('    parityMaxAbsDiff=' + maxDiff.toExponential(3));
    assert.ok(maxDiff < 2e-3, 'parityMaxAbsDiff=' + maxDiff);
  });

  test('112-dim canonical rotation invariance & key slots', () => {
    const m = fk.createKernelMeta('heart', '3');
    const rawHands = Array.from({ length: 4 }, () => new Uint8Array(54));
    rawHands[0][53] = 2; // big joker
    rawHands[0][13 + 1] = 1; // trump rank heart 3
    rawHands[0][11] = 2; // spade K pair (20 pts)
    rawHands[1][13 + 3] = 1; // heart 5 (5 pts)
    rawHands[2][8] = 3; // spade 10 triple (30 pts)
    rawHands[3][26 + 3] = 1; // diamond 5 (5 pts)
    const bottom = new Uint8Array(54);
    bottom[26 + 11] = 2; // diamond K x2 (20 pts)
    const outA = new Float32Array(112);
    const outB = new Float32Array(112);
    leaf.extractLeafFeatures({
      hands: rawHands, bottom, declarerSeat: 0, leaderSeat: 1,
      curDefPts: 30, trumpSuit: 'heart', trumpRank: '3', cardsLeft: 12, meta: m
    }, outA);
    const rotHands = [rawHands[3], rawHands[0], rawHands[1], rawHands[2]];
    leaf.extractLeafFeatures({
      hands: rotHands, bottom, declarerSeat: 1, leaderSeat: 2,
      curDefPts: 30, trumpSuit: 'heart', trumpRank: '3', cardsLeft: 12, meta: m
    }, outB);
    assert.deepStrictEqual(outA, outB, 'declarer-canonical rotation must be exact');
    assert.ok(Math.abs(outA[3] - 20 / 60) < 1e-6, 'bottomPts slot');
    assert.ok(Math.abs(outA[12] - 3 / 12) < 1e-6, 'decSideBigTrumps slot');
    assert.strictEqual(outA[16 + 23], 3 / 4, 'seat0 empty side buckets (heart-is-trump, diamond, club)');
    assert.strictEqual(outA[5], 1, 'leaderRel=1 one-hot');
    assert.strictEqual(outA[8], -1, 'defender leads');
  });

  test('nn-leaf-v1.bin magic/size/SHA256/valR2', () => {
    const buf = fs.readFileSync(binPath);
    assert.strictEqual(buf.toString('ascii', 0, 4), 'HLLV');
    assert.ok(buf.length <= 65536, 'bin size=' + buf.length);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.strictEqual(sha, meta.binSha256, 'sha256 mismatch');
    console.log('    binBytes=' + buf.length + ' valR2=' + meta.valR2.toFixed(4) + ' valRmsePts=' + meta.valRmsePts.toFixed(2));
    assert.ok(meta.valR2 >= 0.75, 'valR2=' + meta.valR2);
  });

  test('1000x extract + forward mean < 0.08ms', () => {
    const model = leaf.loadLeafModel(binPath);
    const scratch = leaf.createLeafScratch();
    const m = fk.createKernelMeta('spade', '7');
    const hands = Array.from({ length: 4 }, (_, s) => {
      const h = new Uint8Array(54);
      for (let i = 0; i < 12; i++) h[(s * 13 + i) % 54]++;
      return h;
    });
    const bottom = new Uint8Array(54);
    const snap = {
      hands, bottom, declarerSeat: 0, leaderSeat: 2, curDefPts: 40,
      trumpSuit: 'spade', trumpRank: '7', cardsLeft: 18, meta: m
    };
    leaf.extractLeafFeatures(snap, scratch.feat);
    leaf.evaluateLeafState(model, scratch.feat, scratch);
    const t0 = performance.now();
    for (let i = 0; i < 1000; i++) {
      leaf.extractLeafFeatures(snap, scratch.feat);
      const v = leaf.evaluateLeafState(model, scratch.feat, scratch);
      if (!Number.isFinite(v)) throw Error('non-finite');
    }
    const meanMs = (performance.now() - t0) / 1000;
    console.log('    extractForwardMeanMs=' + meanMs.toFixed(5));
    assert.ok(meanMs < 0.08, 'meanMs=' + meanMs);
  });

  test('engine contract: mid triggers >=1, endgame triggers 0', () => {
    const mid = makeFixture(28, 1);
    let midCalls = 0;
    engine.evaluateDeepSearch({
      ...mid,
      leafEvaluator(snap) {
        midCalls++;
        assert.strictEqual(snap.hands.length, 4);
        assert.ok(snap.cardsLeft >= 1, 'cardsLeft must be >= 1');
        assert.ok(Number.isFinite(snap.curDefPts));
        return 0;
      }
    });
    assert.ok(midCalls > 0, 'midgame must invoke leafEvaluator');

    const end = makeFixture(12, 2);
    let endCalls = 0;
    engine.evaluateDeepSearch({
      ...end,
      leafEvaluator() {
        endCalls++;
        return 0;
      }
    });
    console.log('    midCalls=' + midCalls + ' endCalls=' + endCalls);
    assert.strictEqual(endCalls, 0, 'endgame direct must never invoke leafEvaluator');
  });

  test('static purity: LF, size, no Math.random, no top-level TypedArray', () => {
    const espree = require('espree');
    const file = path.join(base, 'ai/deep-leaf-value.js');
    const buf = fs.readFileSync(file);
    assert.ok(!buf.includes(13), 'must be pure LF');
    assert.ok(buf.length <= 12288, 'size=' + buf.length);
    const src = buf.toString('utf8');
    assert.ok(!/Math\s*(?:\.\s*random|\[\s*['"]random['"]\s*\])/.test(src), 'no Math.random');
    const ast = espree.parse(src, { ecmaVersion: 'latest', sourceType: 'script' });
    (function visit(n, d) {
      if (!n || typeof n !== 'object') return;
      if (/^(Function|ArrowFunction)/.test(n.type || '')) d++;
      if (!d && n.type === 'NewExpression') {
        assert.ok(!/Array$/.test((n.callee && n.callee.name) || ''), 'no top-level TypedArray');
      }
      for (const v of Object.values(n)) {
        if (Array.isArray(v)) v.forEach(x => visit(x, d));
        else if (v && typeof v === 'object') visit(v, d);
      }
    })(ast, 0);
  });
}

module.exports = { run };
