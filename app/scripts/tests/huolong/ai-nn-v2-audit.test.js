'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');
const espree = require('espree');
const sim = require('../../benchmark-sim');
const advisor = require('../../../games/huolong/ai/nn-advisor');
const { getHintCards } = require('../../../games/huolong/bot');
const rules = require('../../../games/huolong/rules');
const flags = require('../../../games/huolong/ai/ai-flags');
const root = path.resolve(__dirname, '../../../..');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

function realGames() {
  const s = { cheat: 0, calls: 0, midNonzero: 0, nonzero: 0, decisions: 0, illegal: 0, changed: 0 };
  const fail = () => { s.cheat++; throw Error('CHEAT:hidden data'); };
  const trap = new Proxy({}, { get: fail, has: fail, ownKeys: fail, getOwnPropertyDescriptor: fail });
  const original = advisor.computeNnAdvisorDeltas;
  advisor.computeNnAdvisorDeltas = function (...args) {
    if (!args[6].nnAdvisorV2) return original(...args);
    s.calls++;
    const d = original(...args);
    if (d && d.some(x => x !== 0)) {
      s.nonzero++;
      if (args[2].length >= 13 && args[2].length <= 26) s.midNonzero++;
    }
    return d;
  };
  const onFlags = sim.buildProductionEvalFlags({ nnAdvisorV2: true, nnAdvisorV3: false, deepSearchEngine: false });
  const opts = { isVip: true, algoVersion: 'v5', worldCount: 1, maxThinkMs: 8 };
  try {
    for (let pair = 0; pair < 15; pair++) {
      const deal = sim.generateDuplexDeal(pair, 20261224), state = sim.createDealState(deal);
      while (state.hands.top.length || state.off) {
        const seat = (state.leaderIdx + state.off) % 4, pos = sim.SEAT_TURN_ORDER[seat];
        const player = { position: pos, seat, hand: state.hands[pos] };
        const gs = sim.buildAlignedDecisionGs(deal, state, pos, seat, onFlags);
        gs.hands = new Proxy({}, { get: (_t, k) => k === pos || k === String(seat) ? player.hand : fail(), ownKeys: fail });
        gs.players = sim.SEAT_TURN_ORDER.map((p, i) => ({ position: p, hand: i === seat ? player.hand : trap }));
        if (seat !== 0) { gs.bottomCards = trap; gs.visibleBottomCards = trap; gs.bottom = trap; }
        const on = getHintCards(player, gs, opts), after = s.calls;
        const off = getHintCards(player, gs, { ...opts, aiFlags: { ...gs.aiFlags, nnAdvisor: true, nnAdvisorV2: false } });
        assert.strictEqual(s.calls, after, 'v2-off invoked v2 advisor');
        s.decisions++;
        if (!rules.validatePlay(player.hand, on.cardIds, gs).ok) s.illegal++;
        if (!sim.cardIdSetsEqual(on.cardIds, off.cardIds)) s.changed++;
        sim.applyDuplexPlay(deal, state, seat, pos, sim.selectPlayedCards(player.hand, on));
      }
    }
  } finally { advisor.computeNnAdvisorDeltas = original; }
  return s;
}

function baselineAudit() {
  // Captured BEFORE editing, from isolated opening files at b0504483586a44be24c25c76f7f519950b7e0307.
  // Actual getHintCards output for BOTH complete legs, including v4 opponents.
  const expected = [
    [0, 165, 185, 260, '4c937d6342ca33159096dfadfc9138e594fc6cfc634f68c35b930ee85435b4f9'],
    [0, 165, 165, 232, '9039a9994d4daaf8d37e61d42df3f29e1217ef866f4de86c18e2d62485ce377b']
  ];
  assert.strictEqual(flags.DEFAULT_AI_FLAGS.nnAdvisor, true);
  assert.strictEqual(flags.DEFAULT_AI_FLAGS.nnAdvisorV2, true);
  assert.strictEqual(flags.ALL_OFF_AI_FLAGS.nnAdvisorV2, false);
  assert.strictEqual(flags.resolveStage90Flags({}, { nnAdvisorV2: true }).nnAdvisorV2, true);
  const file = path.join(root, 'app/scripts/benchmark-sim.js');
  const m = new Module(file, module);
  m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file)); m.trace = [];
  const source = fs.readFileSync(file, 'utf8').replace('getAutoBuryCards, getHintCards', 'getAutoBuryCards, getHintCards: baseGetHintCards');
  assert.ok(source.includes('getHintCards: baseGetHintCards'));
  m._compile(source + '\nfunction getHintCards(p,g,o) { const r=baseGetHintCards(p,g,o); module.trace.push([p.seat,r.cardIds.slice().sort()]); return r; }', file);
  const isolated = m.exports, clock = Date.now;
  try {
    Date.now = () => 0;
    for (let pair = 0; pair < 2; pair++) {
      m.trace = [];
      const r = isolated.runDuplexPair(pair, isolated.generateDuplexDeal(pair, 20261224), {
        newAlgo: 'v5', baseAlgo: 'v4', newFlags: isolated.buildProductionEvalFlags({ nnAdvisor: true, nnAdvisorV2: false, nnAdvisorV3: false, deepSearchEngine: false })
      }, { worldCount: 1, maxThinkMs: 8 });
      assert.deepStrictEqual([r.pairDiff, r.legA.finalIdleScore, r.legB.finalIdleScore, m.trace.length, sha(JSON.stringify(m.trace))], expected[pair]);
    }
  } finally { Date.now = clock; }
  console.log('    opening Stage121 traces: 492/492 identical (two full duplex pairs)');
}

function staticAudit() {
  for (const [name, max] of [['ai-flags', 6144], ['nn-mlp', 10240], ['nn-advisor', 8192]]) {
    const b = fs.readFileSync(path.join(root, 'app/games/huolong/ai', name + '.js')), src = b.toString('utf8');
    assert.ok(b.length <= max && !b.includes(13), name + ' size/LF');
    assert.ok(!/Math\s*(?:\.\s*random|\[\s*['"]random['"]\s*\])/.test(src));
    const ast = espree.parse(src, { ecmaVersion: 'latest', sourceType: 'script' });
    function visit(n, depth) {
      if (!n || typeof n !== 'object') return;
      if (/^(Function|ArrowFunction)/.test(n.type || '')) depth++;
      if (!depth && n.type === 'NewExpression') assert.ok(!/(?:Array|Buffer)$/.test(n.callee.name || ''), 'module scratch');
      for (const v of Object.values(n)) {
        if (Array.isArray(v)) v.forEach(x => visit(x, depth));
        else if (v && typeof v === 'object') visit(v, depth);
      }
    }
    visit(ast, 0);
    for (const n of ast.body.filter(x => x.type === 'VariableDeclaration' && x.kind !== 'const')) {
      assert.ok(name === 'nn-mlp' && n.kind === 'let' && n.declarations.length === 1);
      const d = n.declarations[0];
      assert.ok(['frozenModelCache', 'frozenModelV2Cache', 'frozenModelV3Cache'].includes(d.id.name) && d.init.value === null);
    }
  }
  for (const [name, bytes, hash] of [
    ['card-utils.js', 45274, 'fa652a873df812494a1a0db957da317f959847558ba19a853afb711f5316e06e'],
    ['nn-weights-v1.json', 39864, 'c6adbf1f441e48c10f3b6da1e9d35cb5dc11391b19c742920220c08b9df2272f']
  ]) {
    const b = fs.readFileSync(path.join(root, 'app/games/huolong/ai', name));
    assert.strictEqual(b.length, bytes); assert.strictEqual(sha(b), hash);
  }
}

function run(test) {
  let real;
  const getReal = () => real || (real = realGames());
  test('nn-v2 audit real E2E hidden-hand/bottom CHEAT Proxy and midgame nonzero', () => {
    const s = getReal(); assert.strictEqual(s.cheat, 0); assert.ok(s.midNonzero > 0);
    console.log('    v2 E2E ' + JSON.stringify(s));
  });
  test('nn-v2 audit >=100 authoritative legal real on decisions', () => {
    assert.ok(getReal().decisions >= 100); assert.strictEqual(getReal().illegal, 0);
  });
  test('nn-v2 audit v2:false exactly matches opening Stage121 default v5', baselineAudit);
  test('nn-v2 audit static scratch/random/LF/bytes and opening SHA guards', staticAudit);
  test('nn-v2 audit metadata isolation and first 15 dev deals change actual plays', () => {
    const { ALL_RESERVED_HOLDOUT_SEEDS: h } = require('../../tune-huolong-weights');
    const { meta } = require('../../../games/huolong/ai/nn-weights-v2.json');
    assert.ok(h.length >= 34); assert.strictEqual(new Set(h).size, h.length);
    const both = [...meta.trainSeeds, ...meta.valSeeds], forbidden = new Set([...h, 20261224, 20261225]);
    assert.ok(meta.trainSeeds.length && meta.valSeeds.length);
    assert.strictEqual(new Set(both).size, both.length);
    both.forEach(s => assert.ok(Number.isSafeInteger(s) && !forbidden.has(s)));
    assert.ok(getReal().changed > 0);
    console.log('    train/val unique=' + both.length + '; sealed=' + h.length + '; consumed=2 (20270129,20270130); play changes=' + getReal().changed);
  });
}
module.exports = { run };
