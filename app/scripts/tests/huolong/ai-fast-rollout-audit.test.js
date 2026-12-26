'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const hintAi = require('../../../games/huolong/hint-ai');
const fastRollout = require('../../../games/huolong/ai/fast-rollout');
const rules = require('../../../games/huolong/rules');
const sim = require('../../benchmark-sim');
const { DEFAULT_AI_FLAGS, findCurrentRoundWinner } = require('../../../games/huolong/ai/card-utils');

const POS = ['top', 'left', 'bottom', 'right'];
const FAST_ROLLOUT_PATH = path.resolve(__dirname, '../../../games/huolong/ai/fast-rollout.js');

function makeCheatProxy(label) {
  return new Proxy({}, {
    get() { throw new Error(`CHEAT:${label}`); },
    has() { throw new Error(`CHEAT:${label}`); },
    ownKeys() { throw new Error(`CHEAT:${label}`); },
    getOwnPropertyDescriptor() { throw new Error(`CHEAT:${label}`); }
  });
}

function verifyMoveLegal(hand, cards, roundPlays, trumpSuit, currentLevel) {
  assert.ok(Array.isArray(cards) && cards.length > 0, 'move must be non-empty');
  const handIds = new Set(hand.map(c => c.id));
  for (const c of cards) {
    assert.ok(handIds.has(c.id), `card not in hand: ${c.id}`);
  }
  const cardIds = cards.map(c => c.id);
  const res = rules.validatePlay(hand, cardIds, { roundPlays: roundPlays || [], trumpSuit, currentLevel });
  assert.ok(res && res.ok, `illegal play: ${JSON.stringify(res)}`);
}

function run(runTest) {

  runTest('fastRolloutEngine defaults to true (Stage115 promoted) and is exposed in DEFAULT_AI_FLAGS / hint-ai', () => {
    assert.strictEqual(DEFAULT_AI_FLAGS.fastRolloutEngine, true);
    assert.strictEqual(hintAi.DEFAULT_AI_FLAGS.fastRolloutEngine, true);
    assert.strictEqual(sim.ALL_OFF_AI_FLAGS.fastRolloutEngine, false);
  });

  runTest('Audit 1: anti-cheat Proxy blocks other seats hands and non-banker bottom', () => {
    const deal = sim.generateDuplexDeal(0, 20261224);
    const myHand = deal.hands.bottom.slice();
    const leadCard = deal.hands.left[0];
    const leftRest = deal.hands.left.slice(1);
    const handsProxy = new Proxy({}, {
      get(_t, prop) {
        if (String(prop) === 'bottom' || String(prop) === '2') return myHand;
        throw new Error(`CHEAT:gs.hands[${String(prop)}]`);
      },
      ownKeys() { throw new Error('CHEAT:ownKeys(gs.hands)'); }
    });
    const gs = {
      trumpSuit: deal.trumpSuit, currentLevel: deal.currentLevel,
      bankerPosition: 'top', bankerSeat: 0, mySeat: 2,
      roundPlays: [{ position: 'left', seat: 1, cards: [leadCard] }],
      playedHistory: [],
      seatHandCounts: { top: deal.hands.top.length, left: leftRest.length, bottom: myHand.length, right: deal.hands.right.length },
      hands: handsProxy,
      bottom: makeCheatProxy('gs.bottom'),
      visibleBottomCards: makeCheatProxy('gs.visibleBottomCards'),
      bottomCards: makeCheatProxy('gs.bottomCards')
    };
    const origNow = Date.now, origRun = fastRollout.runFastKernelRollout;
    let fastRolloutHits = 0; Date.now = () => 0;
    fastRollout.runFastKernelRollout = function (...args) {
      const r = origRun.apply(this, args);
      if (r) fastRolloutHits++;
      return r;
    };
    try {
      const res = hintAi.computeVipHint({ position: 'bottom', hand: myHand }, gs, {
        algoVersion: 'v5', worldCount: 8, maxThinkMs: 500,
        aiFlags: { ...sim.buildProductionEvalFlags(), fastRolloutEngine: true, deepSearchEngine: false }
      });
      assert.ok(fastRolloutHits > 0, `expected fastRolloutHits > 0, got ${fastRolloutHits}`);
      assert.ok(res && Array.isArray(res.cardIds) && res.cardIds.length === 1);
      verifyMoveLegal(myHand, res.cardIds.map(id => myHand.find(c => c.id === id)), gs.roundPlays, gs.trumpSuit, gs.currentLevel);
    } finally { fastRollout.runFastKernelRollout = origRun; Date.now = origNow; }
  });

  runTest('Audit 2: >=100 real decisions under fastRolloutEngine:true pass rules.js', () => {
    const origCompute = hintAi.computeVipHint, origNow = Date.now;
    let checked = 0; Date.now = () => 0;
    const onFlags = { ...sim.buildProductionEvalFlags(), fastRolloutEngine: true };
    try {
      for (let pairIdx = 0; pairIdx < 2; pairIdx++) {
        const deal = sim.generateDuplexDeal(pairIdx, 20261224);
        for (const isNew of [s => s % 2 === 0, s => s % 2 === 1]) {
          const hands = POS.map(p => deal.hands[p].slice()), playedHistory = [];
          let roundPlays = [], leader = 0;
          while (hands[leader].length > 0 && checked < 140) {
            for (let off = 0; off < 4; off++) {
              const seat = (leader + off) % 4, hand = hands[seat];
              const gs = {
                trumpSuit: deal.trumpSuit, currentLevel: deal.currentLevel,
                bankerPosition: POS[0], bankerSeat: 0, mySeat: seat,
                roundPlays: roundPlays.slice(), playedHistory: playedHistory.slice(),
                seatHandCounts: Object.fromEntries(POS.map((p, i) => [p, hands[i].length]))
              };
              const res = origCompute({ position: POS[seat], hand }, gs, {
                algoVersion: isNew(seat) ? 'v5' : 'v4', worldCount: 8, maxThinkMs: 500,
                aiFlags: isNew(seat) ? onFlags : sim.ALL_OFF_AI_FLAGS
              });
              const cards = res.cardIds.map(id => hand.find(c => c.id === id));
              verifyMoveLegal(hand, cards, roundPlays, deal.trumpSuit, deal.currentLevel);
              if (isNew(seat)) checked++;
              const rm = new Set(res.cardIds);
              hands[seat] = hand.filter(c => !rm.has(c.id));
              roundPlays.push({ position: POS[seat], seat, cards });
            }
            const win = findCurrentRoundWinner(roundPlays, deal.trumpSuit, deal.currentLevel);
            leader = Math.max(0, POS.indexOf(win.position));
            playedHistory.push({ plays: roundPlays }); roundPlays = [];
          }
        }
      }
      assert.ok(checked >= 100, `expected >=100 checked decisions, got ${checked}`);
    } finally { Date.now = origNow; }
  });

  runTest('Audit 3: explicit fastRolloutEngine:true matches default v5 identically across 2 full duplex deals', () => {
    const origNow = Date.now;
    Date.now = () => 0;
    try {
      const defCfg = { newAlgo: 'v5', baseAlgo: 'v4', newFlags: { ...sim.buildProductionEvalFlags(), deepSearchEngine: false }, baseFlags: sim.ALL_OFF_AI_FLAGS };
      const onCfg = { newAlgo: 'v5', baseAlgo: 'v4', newFlags: { ...sim.buildProductionEvalFlags(), fastRolloutEngine: true, deepSearchEngine: false }, baseFlags: sim.ALL_OFF_AI_FLAGS };
      for (let pairIdx = 0; pairIdx < 2; pairIdx++) {
        const deal = sim.generateDuplexDeal(pairIdx, 20261224);
        const a1 = sim.playDuplexLeg(deal, s => s % 2 === 0, defCfg, { worldCount: 8, maxThinkMs: 500 });
        const b1 = sim.playDuplexLeg(deal, s => s % 2 === 1, defCfg, { worldCount: 8, maxThinkMs: 500 });
        const a2 = sim.playDuplexLeg(deal, s => s % 2 === 0, onCfg, { worldCount: 8, maxThinkMs: 500 });
        const b2 = sim.playDuplexLeg(deal, s => s % 2 === 1, onCfg, { worldCount: 8, maxThinkMs: 500 });
        assert.strictEqual(a1.bankerPayoff + b1.idlePayoff, a2.bankerPayoff + b2.idlePayoff, `pairDiff mismatch at ${pairIdx}`);
      }
    } finally {
      Date.now = origNow;
    }
  });

  runTest('Audit 4: static audit of fast-rollout.js (no Math.random, no module-level typed arrays, pure LF, <=16384B)', () => {
    const buf = fs.readFileSync(FAST_ROLLOUT_PATH);
    assert.ok(buf.length <= 16384, `fast-rollout.js exceeds 16384B: ${buf.length}`);
    assert.ok(!buf.includes(13), 'fast-rollout.js must use pure LF');
    const src = buf.toString('utf8');
    assert.ok(!src.includes('Math.random'), 'fast-rollout.js must not use Math.random');
    // Check lines before first function declaration have no mutable typed arrays
    const header = src.split(/\nfunction\s+/)[0];
    assert.ok(!/new\s+(Uint8Array|Int16Array|Int32Array|Float64Array|Float32Array)\b/.test(header), 'no module-level typed arrays allowed');
  });

  runTest('Audit 5: end-to-end activation check confirms fastRolloutEngine:true executes runFastKernelRollout', () => {
    const origRun = fastRollout.runFastKernelRollout;
    const origNow = Date.now;
    let callsOn = 0, nonNullOn = 0, callsOff = 0;
    Date.now = () => 0;
    try {
      fastRollout.runFastKernelRollout = function (...args) {
        callsOn++;
        const r = origRun.apply(this, args);
        if (r) nonNullOn++;
        return r;
      };
      const onCfg = { newAlgo: 'v5', baseAlgo: 'v4', newFlags: { ...sim.buildProductionEvalFlags(), fastRolloutEngine: true, deepSearchEngine: false }, baseFlags: sim.ALL_OFF_AI_FLAGS };
      for (let pairIdx = 0; pairIdx < 2; pairIdx++) {
        const deal = sim.generateDuplexDeal(pairIdx, 20261224);
        sim.playDuplexLeg(deal, s => s % 2 === 0, onCfg, { worldCount: 8, maxThinkMs: 500 });
        sim.playDuplexLeg(deal, s => s % 2 === 1, onCfg, { worldCount: 8, maxThinkMs: 500 });
      }
      assert.ok(callsOn > 0, `expected runFastKernelRollout calls > 0, got ${callsOn}`);
      assert.ok(nonNullOn > 0, `expected non-null fast rollout results > 0, got ${nonNullOn}`);

      fastRollout.runFastKernelRollout = function (...args) {
        callsOff++;
        return origRun.apply(this, args);
      };
      const offCfg = { newAlgo: 'v5', baseAlgo: 'v4', newFlags: { ...sim.buildProductionEvalFlags(), fastRolloutEngine: false }, baseFlags: sim.ALL_OFF_AI_FLAGS };
      const deal = sim.generateDuplexDeal(0, 20261224);
      sim.playDuplexLeg(deal, s => s % 2 === 0, offCfg, { worldCount: 8, maxThinkMs: 500 });
      assert.strictEqual(callsOff, 0, `expected 0 calls when fastRolloutEngine:false, got ${callsOff}`);
    } finally {
      fastRollout.runFastKernelRollout = origRun;
      Date.now = origNow;
    }
  });

}

if (require.main === module) {
  run((name, fn) => { fn(); console.log(`  [PASS] ${name}`); });
  console.log('ai-fast-rollout-audit.test.js: 6/6 passed');
}

module.exports = { run };
