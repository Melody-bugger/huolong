'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const espree = require('espree');
const { serialize, deserialize } = require('v8');
const env = require('../../../games/huolong/env');
const fk = require('../../../games/huolong/ai/fast-kernel');
const features = require('../../../games/huolong/ai/nn-features');
const mlp = require('../../../games/huolong/ai/nn-mlp');
const POS = ['top', 'left', 'bottom', 'right'];
const ROOT = path.resolve(__dirname, '../../../..');

function finite(vector, length) {
  assert.strictEqual(vector.length, length);
  for (let i = 0; i < length; i++) assert.ok(Number.isFinite(vector[i]), `nonfinite slot ${i}`);
}

// Real shuffled deal, authoritative legal enumeration and immutable env.step.
// Use a non-reserved seed; no policy evaluation or training is performed.
function midgame() {
  let gs = env.reset(17);
  for (let i = 0; i < 48; i++) {
    const actions = env.getLegalActions(gs, gs.currentTurnPos);
    assert.ok(actions.length > 0);
    const single = actions.find(a => a.cards.length === 1) || actions[0];
    gs = env.step(gs, gs.currentTurnPos, single);
  }
  assert.ok(gs.trickIndex >= 10 && gs.playedHistory.length >= 48);
  assert.ok(POS.every(p => gs.hands[p].length > 10 && gs.hands[p].length < 39));
  return gs;
}

function infer(gs, seat, hand, actions) {
  const meta = fk.createKernelMeta(gs.trumpSuit, gs.currentLevel);
  const state = new Float32Array(136).fill(NaN);
  const ctx = features.encodeStateFeatures(gs, seat, hand, null, meta, state);
  finite(state, 136);
  const hidden = new Float32Array(64).fill(NaN);
  const h1 = new Float32Array(64), h2 = new Float32Array(32);
  const model = mlp.loadFrozenModel();
  mlp.precomputeStateHidden(model, state, hidden);
  finite(hidden, 64);
  const actionBytes = [], scores = [];
  for (const a of actions) {
    const vec = new Float32Array(60).fill(NaN);
    features.encodeActionFeatures(a.cards, ctx, meta, vec);
    finite(vec, 60);
    const score = mlp.scoreActionWithCache(model, hidden, vec, h1, h2);
    assert.ok(Number.isFinite(score));
    finite(h1, 64); finite(h2, 32);
    actionBytes.push(Buffer.from(vec.buffer).toString('hex'));
    scores.push(score);
  }
  assert.ok(scores.length > 0, 'inference must execute, not skip');
  return {
    state: Buffer.from(state.buffer).toString('hex'),
    hidden: Buffer.from(hidden.buffer).toString('hex'), actionBytes,
    scores: Buffer.from(new Float64Array(scores).buffer).toString('hex'), count: scores.length
  };
}

function hiddenAudit() {
  const gs = midgame();
  let traps = 0, cases = 0, candidates = 0;
  const trap = label => {
    const fail = () => { traps++; throw new Error(`hidden read: ${label}`); };
    return new Proxy([], { get: fail, has: fail, ownKeys: fail, getOwnPropertyDescriptor: fail });
  };
  for (let seat = 0; seat < 4; seat++) {
    const hand = gs.hands[POS[seat]];
    // Enumerate before installing traps; scoring receives only the real legal list.
    const actions = env.getLegalActions(gs, POS[seat]);
    const hands = {};
    for (let other = 0; other < 4; other++) {
      const value = other === seat ? hand : trap(`hands[${other}]`);
      hands[other] = value; hands[POS[other]] = value;
    }
    const guarded = { ...gs, hands };
    if (seat !== 0) {
      guarded.bottom = trap('bottom');
      guarded.bottomCards = trap('bottomCards');
      guarded.visibleBottomCards = trap('visibleBottomCards');
    }
    const result = infer(guarded, seat, hand, actions);
    assert.strictEqual(result.count, actions.length);
    candidates += result.count; cases++;
  }
  assert.strictEqual(traps, 0);
  assert.strictEqual(cases, 4);
  assert.ok(candidates >= 4);
  console.log(`    NN audit executed: seats=${cases}, legal candidates=${candidates}, hidden traps=${traps}`);
}

function relativeAudit() {
  const gs = midgame(), meta = fk.createKernelMeta(gs.trumpSuit, gs.currentLevel);
  // Literal independent oracle: rows are absolute top/left/bottom/right;
  // asymmetry includes trump and distinguishes every seat and every suit.
  const belief = { knownVoids: [new Set(['spade', 'TRUMP']), new Set(['heart']),
    new Set(['diamond', 'club']), new Set(['spade', 'heart', 'club'])] };
  const expected = [
    [1,0,0,0,1, 0,1,0,0,0, 0,0,1,1,0, 1,1,0,1,0],
    [0,1,0,0,0, 0,0,1,1,0, 1,1,0,1,0, 1,0,0,0,1],
    [0,0,1,1,0, 1,1,0,1,0, 1,0,0,0,1, 0,1,0,0,0],
    [1,1,0,1,0, 1,0,0,0,1, 0,1,0,0,0, 0,0,1,1,0]
  ];
  for (let seat = 0; seat < 4; seat++) {
    const s = new Float32Array(136).fill(NaN);
    const ctx = features.encodeStateFeatures(gs, seat, gs.hands[POS[seat]], belief, meta, s);
    finite(s, 136);
    assert.deepStrictEqual(Array.from(s.slice(108, 128)), expected[seat], `relative void alignment seat ${seat}`);
    for (const a of env.getLegalActions(gs, POS[seat])) {
      const v = new Float32Array(60).fill(NaN);
      features.encodeActionFeatures(a.cards, ctx, meta, v); finite(v, 60);
    }
  }
}

function purityAudit() {
  const gs = midgame(), seat = POS.indexOf(gs.currentTurnPos), hand = gs.hands[POS[seat]];
  const actions = env.getLegalActions(gs, POS[seat]);
  const before = deserialize(serialize(gs)), handBefore = deserialize(serialize(hand));
  const actionBefore = deserialize(serialize(actions));
  const first = infer(gs, seat, hand, actions);
  for (let i = 0; i < 2; i++) assert.deepStrictEqual(infer(gs, seat, hand, actions), first);
  assert.deepStrictEqual(gs, before); assert.deepStrictEqual(hand, handBefore);
  assert.deepStrictEqual(actions, actionBefore);
}

function staticAudit() {
  const caps = {
    'app/games/huolong/ai/card-utils.js': 47104,
    'app/games/huolong/ai/ai-flags.js': 6144,
    'app/games/huolong/ai/nn-features.js': 12288,
    'app/games/huolong/ai/nn-mlp.js': 10240,
    'app/games/huolong/ai/nn-weights-v1.json': 51200,
    'app/scripts/train-huolong-nn.js': 16384,
    'app/scripts/tests/huolong/ai-nn-core.test.js': 6144,
    'app/scripts/tests/huolong/ai-nn-audit.test.js': 10240
  };
  for (const [file, cap] of Object.entries(caps)) {
    const b = fs.readFileSync(path.join(ROOT, file));
    assert.ok(b.length <= cap, `${file}: ${b.length} > ${cap}`);
    assert.ok(!b.includes(13), `${file}: CR byte`);
  }
  for (const name of ['nn-features.js', 'nn-mlp.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'app/games/huolong/ai', name), 'utf8');
    assert.ok(!/Math\s*(?:\.\s*random|\[\s*['"]random['"]\s*\])/.test(src), `${name}: random`);
    const ast = espree.parse(src, { ecmaVersion: 'latest', sourceType: 'script' });
    // AST traversal covers multiline declarations and all top-level statements,
    // unlike a prefix regex that stops at the first function declaration.
    function visit(node, functionDepth) {
      if (!node || typeof node !== 'object') return;
      if (/^(Function|ArrowFunction)/.test(node.type || '')) functionDepth++;
      if (!functionDepth && node.type === 'NewExpression') {
        assert.ok(!/(?:Array|Buffer)$/.test(node.callee.name || ''), `${name}: module scratch allocation`);
      }
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(n => visit(n, functionDepth));
        else if (value && typeof value === 'object') visit(value, functionDepth);
      }
    }
    visit(ast, 0);
    for (const node of ast.body.filter(n => n.type === 'VariableDeclaration')) {
      if (node.kind === 'const') continue;
      // Existing lazy decoded weights cache is not inference scratch state.
      assert.ok(name === 'nn-mlp.js' && node.kind === 'let' && node.declarations.length === 1
        && ['frozenModelCache', 'frozenModelV2Cache', 'frozenModelV3Cache'].includes(node.declarations[0].id.name)
        && node.declarations[0].init.type === 'Literal' && node.declarations[0].init.value === null,
      `${name}: mutable module state`);
    }
  }
}

function metadataAudit() {
  const { ALL_RESERVED_HOLDOUT_SEEDS: holdout } = require('../../tune-huolong-weights');
  // 封存种子随 Stage 递增，Stage121 当前为 32；下限保护与全量去重分别校验。
  assert.ok(holdout.length >= 30); assert.strictEqual(new Set(holdout).size, holdout.length);
  const forbidden = new Set([...holdout, 20261224, 20261225]);
  const { meta } = JSON.parse(fs.readFileSync(path.join(ROOT, 'app/games/huolong/ai/nn-weights-v1.json'), 'utf8'));
  for (const seeds of [meta.trainSeeds, meta.valSeeds]) {
    assert.ok(Array.isArray(seeds) && seeds.length > 0);
    assert.strictEqual(new Set(seeds).size, seeds.length);
    for (const seed of seeds) assert.ok(Number.isSafeInteger(seed) && !forbidden.has(seed), `forbidden seed ${seed}`);
  }
  assert.ok(meta.trainSeeds.every(s => !meta.valSeeds.includes(s)), 'train/val overlap');
  for (const key of ['valR2', 'valRmse', 'naiveBaselineRmse', 'trainSamples']) assert.ok(Number.isFinite(meta[key]), key);
  assert.ok(meta.valR2 >= 0.35); assert.ok(meta.valRmse >= 0 && meta.naiveBaselineRmse > 0);
  assert.ok(meta.valRmse < meta.naiveBaselineRmse * 0.85);
  assert.ok(Number.isSafeInteger(meta.trainSamples) && meta.trainSamples >= 30000);
  console.log(`    NN metadata: ${JSON.stringify(meta)}; reserved seeds=${holdout.length}; holdout evaluations=0`);
}

function run(test) {
  test('NN independent audit 1: real midgame hidden-card traps and all legal candidates', hiddenAudit);
  test('NN independent audit 2: all finite slots and literal relative void oracle for four seats', relativeAudit);
  test('NN independent audit 3: three bit-identical inferences and zero input pollution', purityAudit);
  test('NN independent audit 4: LF size random and AST module-state inspection', staticAudit);
  test('NN independent audit 5: weight metadata quality and all current reserved seeds isolation', metadataAudit);
}
module.exports = { run };
