'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const fb = require('../../../games/huolong/ai/fast-bottom-search');
const { getAutoBuryCards } = require('../../../games/huolong/bot');
const sim = require('../../benchmark-sim');
const { DEFAULT_AI_FLAGS } = require('../../../games/huolong/ai/card-utils');
const hint = require('../../../games/huolong/hint-ai');

const FB_PATH = path.resolve(__dirname, '../../../games/huolong/ai/fast-bottom-search.js');
const cheatProxy = label => new Proxy({}, {
  get() { throw new Error(`CHEAT:${label}`); },
  has() { throw new Error(`CHEAT:${label}`); },
  ownKeys() { throw new Error(`CHEAT:${label}`); },
  getOwnPropertyDescriptor() { throw new Error(`CHEAT:${label}`); }
});

function make45(pairIdx, seed = 20261224) {
  const deal = sim.generateDuplexDeal(pairIdx, seed);
  return { deal, pool: deal.hands.top.concat(deal.bottomCards) };
}

function run(test) {
  test('fastBottomSearch defaults to false in DEFAULT_AI_FLAGS / hint-ai / ALL_OFF_AI_FLAGS', () => {
    assert.strictEqual(DEFAULT_AI_FLAGS.fastBottomSearch, false);
    assert.strictEqual(hint.DEFAULT_AI_FLAGS.fastBottomSearch, false);
    assert.strictEqual(sim.ALL_OFF_AI_FLAGS.fastBottomSearch, false);
  });

  test('Audit 1: anti-cheat Proxy blocks other hands & searchBestBottom hits > 0', () => {
    const orig = fb.searchBestBottom;
    let calls = 0;
    fb.searchBestBottom = function (...args) { calls++; return orig.apply(this, args); };
    try {
      for (let i = 0; i < 6; i++) {
        const { deal, pool } = make45(i);
        const gs = {
          trumpSuit: deal.trumpSuit, currentLevel: deal.currentLevel,
          aiFlags: { ...sim.buildProductionEvalFlags(), tacticsBottom: true, fastBottomSearch: true },
          hands: new Proxy({}, {
            get(_t, p) { if (String(p) === 'top' || String(p) === '0') return pool; throw new Error(`CHEAT:hands[${String(p)}]`); },
            ownKeys() { throw new Error('CHEAT:ownKeys'); }
          }),
          bottom: cheatProxy('bottom'),
          visibleBottomCards: cheatProxy('visibleBottomCards'),
          bottomCards: cheatProxy('bottomCards')
        };
        const ids = getAutoBuryCards({ position: 'top', seat: 0, hand: pool }, gs);
        assert.strictEqual(ids.length, 6, `expected 6 buried ids, got ${ids.length}`);
        const poolIds = new Set(pool.map(c => c.id));
        for (const id of ids) assert.ok(poolIds.has(id), `invalid id ${id}`);
      }
      assert.ok(calls > 0, `expected searchBestBottom calls > 0, got ${calls}`);
    } finally {
      fb.searchBestBottom = orig;
    }
  });

  test('Audit 2: 30 real deals 45-choose-6 physical id legality & partition equality', () => {
    for (let i = 0; i < 30; i++) {
      const { deal, pool } = make45(i);
      const gs = {
        trumpSuit: deal.trumpSuit, currentLevel: deal.currentLevel,
        aiFlags: { ...sim.buildProductionEvalFlags(), tacticsBottom: true, fastBottomSearch: true }
      };
      const ids = getAutoBuryCards({ position: 'top', seat: 0, hand: pool }, gs);
      assert.strictEqual(ids.length, 6, `deal ${i}: len=${ids.length}`);
      assert.strictEqual(new Set(ids).size, 6, `deal ${i}: duplicate ids`);
      const buriedSet = new Set(ids);
      const bottom = pool.filter(c => buriedSet.has(c.id));
      const rem = pool.filter(c => !buriedSet.has(c.id));
      assert.strictEqual(bottom.length, 6, `deal ${i}: bottom!=6`);
      assert.strictEqual(rem.length, 39, `deal ${i}: rem!=39`);
      const union = new Set([...bottom, ...rem].map(c => c.id));
      assert.strictEqual(union.size, 45, `deal ${i}: union!=45`);
      for (const c of pool) assert.ok(union.has(c.id), `deal ${i}: lost card ${c.id}`);
    }
  });

  test('Audit 3: fastBottomSearch:false identical to baseline & v4 tacticsBottom:false never triggers searchBestBottom', () => {
    const orig = fb.searchBestBottom;
    let callsOff = 0, callsV4 = 0;
    try {
      for (let i = 0; i < 6; i++) {
        const { deal, pool } = make45(i);
        fb.searchBestBottom = function (...args) { callsOff++; return orig.apply(this, args); };
        const base = getAutoBuryCards({ position: 'top', seat: 0, hand: pool }, {
          trumpSuit: deal.trumpSuit, currentLevel: deal.currentLevel,
          aiFlags: { ...sim.buildProductionEvalFlags(), tacticsBottom: true }
        });
        const off = getAutoBuryCards({ position: 'top', seat: 0, hand: pool }, {
          trumpSuit: deal.trumpSuit, currentLevel: deal.currentLevel,
          aiFlags: { ...sim.buildProductionEvalFlags(), tacticsBottom: true, fastBottomSearch: false }
        });
        assert.deepStrictEqual(off, base, `deal ${i}: off != base`);
        fb.searchBestBottom = function (...args) { callsV4++; return orig.apply(this, args); };
        getAutoBuryCards({ position: 'top', seat: 0, hand: pool }, {
          trumpSuit: deal.trumpSuit, currentLevel: deal.currentLevel,
          aiFlags: { ...sim.ALL_OFF_AI_FLAGS, tacticsBottom: false, fastBottomSearch: true }
        });
      }
      assert.strictEqual(callsOff, 0, `expected 0 calls when off, got ${callsOff}`);
      assert.strictEqual(callsV4, 0, `expected 0 calls when tacticsBottom:false, got ${callsV4}`);
    } finally {
      fb.searchBestBottom = orig;
    }
  });

  test('Audit 4: static audit of fast-bottom-search.js (pure LF, <=16384B, zero forbidden tokens/top-level TypedArray)', () => {
    const buf = fs.readFileSync(FB_PATH);
    assert.ok(buf.length <= 16384 && !buf.includes(13), `size/LF invalid: ${buf.length}`);
    const src = buf.toString('utf8');
    for (const bad of ['Math.random', 'Date.now', 'hrtime', 'gs.hands']) assert.ok(!src.includes(bad), bad);
    assert.ok(!/new\s+(Uint8Array|Int16Array|Int32Array|Float64Array|Float32Array)\b/.test(src.split(/\nfunction\s+/)[0]));
  });

  test('Audit 5: non-zero bury change rate on first 15 dev deals (anti pairedSE===0)', () => {
    let changed = 0;
    for (let i = 0; i < 15; i++) {
      const { deal, pool } = make45(i);
      const off = getAutoBuryCards({ position: 'top', seat: 0, hand: pool }, {
        trumpSuit: deal.trumpSuit, currentLevel: deal.currentLevel,
        aiFlags: { ...sim.buildProductionEvalFlags(), tacticsBottom: true, fastBottomSearch: false }
      }).slice().sort().join(',');
      const on = getAutoBuryCards({ position: 'top', seat: 0, hand: pool }, {
        trumpSuit: deal.trumpSuit, currentLevel: deal.currentLevel,
        aiFlags: { ...sim.buildProductionEvalFlags(), tacticsBottom: true, fastBottomSearch: true }
      }).slice().sort().join(',');
      if (on !== off) changed++;
    }
    assert.ok(changed >= 1, `expected >=1 bury change in 15 deals, got ${changed}`);
  });
}

if (require.main === module) {
  run((n, fn) => { fn(); console.log(`  [PASS] ${n}`); });
  console.log('ai-fast-bottom-audit.test.js: 6/6 passed');
}
module.exports = { run };
