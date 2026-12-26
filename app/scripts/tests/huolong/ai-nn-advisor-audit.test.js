'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sim = require('../../benchmark-sim');
const advisor = require('../../../games/huolong/ai/nn-advisor');
const { getHintCards } = require('../../../games/huolong/bot');
const rules = require('../../../games/huolong/rules');
const { DEFAULT_AI_FLAGS, resolveStage90Flags } = require('../../../games/huolong/ai/ai-flags');
const CARD_SHA = 'fa652a873df812494a1a0db957da317f959847558ba19a853afb711f5316e06e';

function auditRealGames() {
  const stats = { cheat: 0, calls: 0, nonzero: 0, midNonzero: 0, decisions: 0, illegal: 0, changed: 0 };
  const fail = () => { stats.cheat++; throw new Error('CHEAT:hidden data'); };
  const trap = new Proxy({}, { get: fail, has: fail, ownKeys: fail, getOwnPropertyDescriptor: fail });
  const original = advisor.computeNnAdvisorDeltas;
  advisor.computeNnAdvisorDeltas = function (...args) {
    stats.calls++;
    const out = original(...args);
    if (out && out.some(x => x !== 0)) {
      stats.nonzero++;
      if (args[2].length >= 13 && args[2].length <= 26) stats.midNonzero++;
    }
    return out;
  };
  const flags = sim.buildProductionEvalFlags({ nnAdvisor: true });
  const opts = { isVip: true, algoVersion: 'v5', worldCount: 1, maxThinkMs: 8 };
  try {
    for (let pair = 0; pair < 15; pair++) {
      const deal = sim.generateDuplexDeal(pair, 20261224);
      const state = sim.createDealState(deal);
      while (state.hands.top.length || state.off) {
        const seat = (state.leaderIdx + state.off) % 4;
        const pos = sim.SEAT_TURN_ORDER[seat];
        const player = { position: pos, seat, hand: state.hands[pos] };
        const gs = sim.buildAlignedDecisionGs(deal, state, pos, seat, flags);
        gs.hands = new Proxy({}, { get: (_t, k) => k === pos || k === String(seat) ? player.hand : fail(), ownKeys: fail });
        gs.players = sim.SEAT_TURN_ORDER.map((p, i) => ({ position: p, hand: i === seat ? player.hand : trap }));
        if (seat !== 0) {
          gs.bottomCards = trap;
          gs.visibleBottomCards = trap;
          gs.bottom = trap;
        }
        const before = stats.calls;
        const on = getHintCards(player, gs, opts);
        assert.ok(stats.calls - before <= 1, 'advisor called more than once per decision');
        const afterOn = stats.calls;
        const off = getHintCards(player, gs, { ...opts, aiFlags: { ...gs.aiFlags, nnAdvisor: false, nnAdvisorV2: false, nnAdvisorV3: false } });
        assert.strictEqual(stats.calls, afterOn, 'off invoked advisor');
        stats.decisions++;
        if (!rules.validatePlay(player.hand, on.cardIds, gs).ok) stats.illegal++;
        if (!sim.cardIdSetsEqual(on.cardIds, off.cardIds)) stats.changed++;
        const played = sim.selectPlayedCards(player.hand, on);
        sim.applyDuplexPlay(deal, state, seat, pos, played);
      }
    }
  } finally {
    advisor.computeNnAdvisorDeltas = original;
  }
  return stats;
}

function run(test) {
  let real;
  const getReal = () => real || (real = auditRealGames());
  test('nn-advisor audit real midgame CHEAT Proxy zero hits and nonzero fusion', () => {
    const s = getReal();
    assert.strictEqual(s.cheat, 0);
    assert.ok(s.midNonzero > 0, JSON.stringify(s));
    console.log('    real E2E audit ' + JSON.stringify(s));
  });
  test('nn-advisor audit >=100 real on decisions are rules.validatePlay legal', () => {
    const s = getReal();
    assert.ok(s.decisions >= 100);
    assert.strictEqual(s.illegal, 0);
  });
  test('nn-advisor audit explicit on equals default v5 pairDiff in two full duplex pairs', () => {
    assert.strictEqual(DEFAULT_AI_FLAGS.nnAdvisor, true);
    assert.strictEqual(resolveStage90Flags({}, {}).nnAdvisor, true);
    const defaults = sim.buildProductionEvalFlags();
    const on = { ...defaults, nnAdvisor: true };
    const opts = { worldCount: 1, maxThinkMs: 8 };
    const clock = Date.now;
    const values = [];
    try {
      Date.now = () => 0;
      for (let pair = 0; pair < 2; pair++) {
        const deal = sim.generateDuplexDeal(pair, 20261224);
        const a = sim.runDuplexPair(pair, deal, { newAlgo: 'v5', baseAlgo: 'v4', newFlags: defaults }, opts);
        const b = sim.runDuplexPair(pair, deal, { newAlgo: 'v5', baseAlgo: 'v4', newFlags: on }, opts);
        assert.strictEqual(b.pairDiff, a.pairDiff);
        assert.strictEqual(b.legA.finalIdleScore, a.legA.finalIdleScore);
        assert.strictEqual(b.legB.finalIdleScore, a.legB.finalIdleScore);
        values.push({ pair, defaultPairDiff: a.pairDiff, onPairDiff: b.pairDiff });
      }
    } finally { Date.now = clock; }
    console.log('    on/default duplex ' + JSON.stringify(values));
  });
  test('nn-advisor audit byte/LF/random/top-level buffer and card-utils snapshot guards', () => {
    for (const [name, max] of [['nn-advisor', 8192], ['ai-flags', 6144]]) {
      const bytes = fs.readFileSync(path.join(__dirname, '../../../games/huolong/ai', name + '.js'));
      const src = bytes.toString('utf8');
      assert.ok(bytes.length <= max, name + ' exceeds byte limit');
      assert.ok(!src.includes('\r'), name + ' must be LF');
      assert.ok(!/Math\.random/.test(src));
      assert.ok(!/^(?:const|let|var)\s+.*new\s+(?:Float|Uint|Int|BigInt|BigUint)\d*(?:Clamped)?Array/m.test(src));
    }
    const cards = fs.readFileSync(path.join(__dirname, '../../../games/huolong/ai/card-utils.js'));
    assert.strictEqual(cards.length, 45274);
    assert.strictEqual(crypto.createHash('sha256').update(cards).digest('hex'), CARD_SHA);
  });
  test('nn-advisor audit first 15 dev deals produce real on/off play changes', () => {
    assert.ok(getReal().changed > 0, JSON.stringify(getReal()));
  });
}
module.exports = { run };
