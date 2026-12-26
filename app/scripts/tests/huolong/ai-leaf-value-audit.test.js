'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const lv = require('../../../games/huolong/ai/rollout-leaf-value');
const rules = require('../../../games/huolong/rules');
const sim = require('../../benchmark-sim');
const tune = require('../../tune-huolong-weights');
const { DEFAULT_AI_FLAGS, findCurrentRoundWinner } = require('../../../games/huolong/ai/card-utils');

const POS = ['top', 'left', 'bottom', 'right'];
const LV_PATH = path.resolve(__dirname, '../../../games/huolong/ai/rollout-leaf-value.js');
const FR_PATH = path.resolve(__dirname, '../../../games/huolong/ai/fast-rollout.js');
const HINT_PATH = path.resolve(__dirname, '../../../games/huolong/hint-ai.js');
const reloadHint = () => { delete require.cache[HINT_PATH]; return require(HINT_PATH); };
const cheatProxy = label => new Proxy({}, {
  get() { throw new Error(`CHEAT:${label}`); },
  has() { throw new Error(`CHEAT:${label}`); },
  ownKeys() { throw new Error(`CHEAT:${label}`); },
  getOwnPropertyDescriptor() { throw new Error(`CHEAT:${label}`); }
});

function checkLegal(hand, cards, roundPlays, trumpSuit, currentLevel) {
  assert.ok(Array.isArray(cards) && cards.length > 0, 'empty move');
  const ids = new Set(hand.map(c => c.id));
  for (const c of cards) assert.ok(ids.has(c.id), `missing card ${c.id}`);
  const r = rules.validatePlay(hand, cards.map(c => c.id), { roundPlays: roundPlays || [], trumpSuit, currentLevel });
  assert.ok(r && r.ok, `illegal play: ${JSON.stringify(r)}`);
}

function playDeal(hint, pairIdx, flags, onStep) {
  const deal = sim.generateDuplexDeal(pairIdx, 20261224);
  const hands = POS.map(p => deal.hands[p].slice()), playedHistory = [];
  let roundPlays = [], leader = 0;
  while (hands[leader].length > 0) {
    for (let off = 0; off < 4; off++) {
      const seat = (leader + off) % 4, hand = hands[seat];
      const gs = {
        trumpSuit: deal.trumpSuit, currentLevel: deal.currentLevel,
        bankerPosition: POS[0], bankerSeat: 0, mySeat: seat,
        roundPlays: roundPlays.slice(), playedHistory: playedHistory.slice(),
        seatHandCounts: Object.fromEntries(POS.map((p, i) => [p, hands[i].length]))
      };
      if (onStep && onStep({ deal, hands, seat, hand, gs, roundPlays, playedHistory, leader }) === false) return;
      const res = hint.computeVipHint({ position: POS[seat], hand }, gs, {
        algoVersion: 'v5', worldCount: 8, maxThinkMs: 500, aiFlags: flags
      });
      const cards = res.cardIds.map(id => hand.find(c => c.id === id));
      if (onStep) checkLegal(hand, cards, roundPlays, deal.trumpSuit, deal.currentLevel);
      const rm = new Set(res.cardIds);
      hands[seat] = hand.filter(c => !rm.has(c.id));
      roundPlays.push({ position: POS[seat], seat, cards });
    }
    const win = findCurrentRoundWinner(roundPlays, deal.trumpSuit, deal.currentLevel);
    leader = Math.max(0, POS.indexOf(win.position));
    playedHistory.push({ plays: roundPlays }); roundPlays = [];
  }
}

function run(test) {
  test('fastRolloutLeafValue defaults to false', () => {
    const hint = require(HINT_PATH);
    assert.strictEqual(DEFAULT_AI_FLAGS.fastRolloutLeafValue, false);
    assert.strictEqual(hint.DEFAULT_AI_FLAGS.fastRolloutLeafValue, false);
    assert.strictEqual(sim.ALL_OFF_AI_FLAGS.fastRolloutLeafValue, false);
  });

  test('Audit 1: midgame anti-cheat Proxy blocks hidden hands/bottom & predictFutureDefPts hits > 0', () => {
    const origPred = lv.predictFutureDefPts, origNow = Date.now;
    let hits = 0, tested = 0; Date.now = () => 0;
    lv.predictFutureDefPts = function (...a) { hits++; return origPred.apply(this, a); };
    try {
      const hint = reloadHint();
      const onFlags = { ...sim.buildProductionEvalFlags(), fastRolloutLeafValue: true };
      playDeal(hint, 0, onFlags, ctx => {
        if (ctx.seat === 0 || ctx.hand.length < 15 || ctx.hand.length > 35) return true;
        const gs = {
          ...ctx.gs,
          hands: new Proxy({}, {
            get(_t, p) { if (String(p) === POS[ctx.seat] || String(p) === String(ctx.seat)) return ctx.hand; throw new Error(`CHEAT:hands[${String(p)}]`); },
            ownKeys() { throw new Error('CHEAT:ownKeys'); }
          }),
          bottom: cheatProxy('bottom'),
          visibleBottomCards: cheatProxy('visibleBottomCards'),
          bottomCards: cheatProxy('bottomCards')
        };
        const res = hint.computeVipHint({ position: POS[ctx.seat], hand: ctx.hand }, gs, {
          algoVersion: 'v5', worldCount: 8, maxThinkMs: 500, aiFlags: onFlags
        });
        checkLegal(ctx.hand, res.cardIds.map(id => ctx.hand.find(c => c.id === id)), ctx.roundPlays, ctx.deal.trumpSuit, ctx.deal.currentLevel);
        tested++;
        return tested < 6;
      });
      assert.ok(tested > 0 && hits > 0, `expected tested>0 & hits>0, got tested=${tested} hits=${hits}`);
    } finally { lv.predictFutureDefPts = origPred; Date.now = origNow; reloadHint(); }
  });

  test('Audit 2: >=100 real decisions under fastRolloutLeafValue:true pass rules.js', () => {
    const origNow = Date.now; Date.now = () => 0; let checked = 0;
    try {
      const hint = reloadHint();
      const onFlags = { ...sim.buildProductionEvalFlags(), fastRolloutLeafValue: true };
      for (let i = 0; i < 2 && checked < 140; i++) playDeal(hint, i, onFlags, () => { checked++; return checked <= 140; });
      assert.ok(checked >= 100, `checked=${checked}`);
    } finally { Date.now = origNow; }
  });

  test('Audit 3: fastRolloutLeafValue:false matches default v5 on 2 duplex deals', () => {
    const origNow = Date.now; Date.now = () => 0;
    try {
      const c1 = { newAlgo: 'v5', baseAlgo: 'v4', newFlags: sim.buildProductionEvalFlags(), baseFlags: sim.ALL_OFF_AI_FLAGS };
      const c2 = { newAlgo: 'v5', baseAlgo: 'v4', newFlags: { ...sim.buildProductionEvalFlags(), fastRolloutLeafValue: false }, baseFlags: sim.ALL_OFF_AI_FLAGS };
      for (let i = 0; i < 2; i++) {
        const d = sim.generateDuplexDeal(i, 20261224);
        const a1 = sim.playDuplexLeg(d, s => s % 2 === 0, c1, { worldCount: 8, maxThinkMs: 500 });
        const b1 = sim.playDuplexLeg(d, s => s % 2 === 1, c1, { worldCount: 8, maxThinkMs: 500 });
        const a2 = sim.playDuplexLeg(d, s => s % 2 === 0, c2, { worldCount: 8, maxThinkMs: 500 });
        const b2 = sim.playDuplexLeg(d, s => s % 2 === 1, c2, { worldCount: 8, maxThinkMs: 500 });
        assert.strictEqual(a1.bankerPayoff + b1.idlePayoff, a2.bankerPayoff + b2.idlePayoff, `pairDiff mismatch ${i}`);
      }
    } finally { Date.now = origNow; }
  });

  test('Audit 4: static audit (LF, sizes, forbidden tokens, no top-level TypedArray, zero train/val seed leak)', () => {
    for (const [p, cap] of [[LV_PATH, 10240], [FR_PATH, 16384]]) {
      const buf = fs.readFileSync(p);
      assert.ok(buf.length <= cap && !buf.includes(13), `size/LF invalid: ${p} ${buf.length}`);
      const src = buf.toString('utf8');
      for (const bad of ['Math.random', 'Date.now', 'hrtime', 'gs.hands']) assert.ok(!src.includes(bad), `${p}: ${bad}`);
      assert.ok(!/new\s+(Uint8Array|Int16Array|Int32Array|Float64Array|Float32Array)\b/.test(src.split(/\nfunction\s+/)[0]));
    }
    const reserved = new Set([...tune.ALL_RESERVED_HOLDOUT_SEEDS, 20261224, 20261225]);
    for (const s of [...lv.LEAF_VALUE_CONFIG.trainSeeds, ...lv.LEAF_VALUE_CONFIG.valSeeds]) {
      assert.ok(!reserved.has(s), `seed leak detected: ${s}`);
    }
  });

  test('Audit 5: non-zero decision changes on first 10 dev deals (on vs off, anti pairedSE===0)', () => {
    const origNow = Date.now; Date.now = () => 0; let changed = 0;
    try {
      const hint = reloadHint();
      const offFlags = { ...sim.buildProductionEvalFlags(), fastRolloutLeafValue: false };
      const onFlags = { ...sim.buildProductionEvalFlags(), fastRolloutLeafValue: true };
      for (let i = 0; i < 10 && changed === 0; i++) {
        playDeal(hint, i, offFlags, ctx => {
          const rOff = hint.computeVipHint({ position: POS[ctx.seat], hand: ctx.hand }, ctx.gs, {
            algoVersion: 'v5', worldCount: 8, maxThinkMs: 500, aiFlags: offFlags
          }).cardIds.slice().sort().join(',');
          const rOn = hint.computeVipHint({ position: POS[ctx.seat], hand: ctx.hand }, ctx.gs, {
            algoVersion: 'v5', worldCount: 8, maxThinkMs: 500, aiFlags: onFlags
          }).cardIds.slice().sort().join(',');
          if (rOn !== rOff) { changed++; return false; }
          return true;
        });
      }
      assert.ok(changed >= 1, `expected >=1 changed decision in 10 dev deals, got ${changed}`);
    } finally { Date.now = origNow; reloadHint(); }
  });
}

if (require.main === module) {
  run((n, fn) => { fn(); console.log(`  [PASS] ${n}`); });
  console.log('ai-leaf-value-audit.test.js: 6/6 passed');
}
module.exports = { run };
