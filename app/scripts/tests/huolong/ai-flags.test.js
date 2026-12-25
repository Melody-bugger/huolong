/**
 * Stage 93 插空小修 P2-1：aiFlags 中局 PIMC 开关解耦确定性单测
 * 独立运行：node app/scripts/tests/huolong/ai-flags.test.js
 * 被统一入口 auto-discovered：导出 run(test)
 */
'use strict';
const assert = require('assert');
const env = require('../../../games/huolong/env');
const bot = require('../../../games/huolong/bot');
const hintAi = require('../../../games/huolong/hint-ai');
const { DEFAULT_AI_FLAGS, resolveStage90Flags } = require('../../../games/huolong/ai/card-utils');

const SEAT = ['top', 'left', 'bottom', 'right'];

function findMidPimcPosition() {
  let state = env.reset(20261224);
  let rng = (20261224 + 777) >>> 0;
  const rnd = () => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    return rng / 4294967296;
  };
  let steps = 0;
  while (state.phase === 'playing' && steps < 400) {
    steps++;
    const pos = state.currentTurnPos;
    const hand = state.hands[pos];
    const acts = env.getLegalActions(state, pos);
    if (hand.length >= 9 && hand.length <= 14 && acts.length >= 2) {
      const view = env.getView(state, pos);
      const gs = {
        ...view,
        trumpSuit: state.trumpSuit,
        trumpRank: state.currentLevel,
        currentLevel: state.currentLevel,
        bankerSeat: 0,
        bankerPosition: 'top',
        mySeat: SEAT.indexOf(pos),
        roundPlays: view.roundPlays,
        playedHistory: view.playedHistory,
        eventLoopLagMs: 0
      };
      const player = { position: pos, seat: SEAT.indexOf(pos), hand: hand.map((c) => ({ ...c })) };
      const baseOpts = { isVip: true, algoVersion: 'v5', maxThinkMs: 500, worldCount: 4 };
      const flagsOn = { tactics: true, bid: true, bayesian: true, equivTt: true, endgamePimc: false, midPimc: true };
      const probe = bot.getHintCards(player, gs, { ...baseOpts, aiFlags: flagsOn });
      if (probe.analysis && probe.analysis.pimcMode === 'mid') {
        return { pos, handLen: hand.length, acts: acts.length, gs, player, baseOpts, flagsOn, steps };
      }
    }
    const act = acts[Math.floor(rnd() * acts.length)];
    state = env.step(state, pos, act);
  }
  return null;
}

function runFlagsTests(test) {
  test('test_ai_flags_defaults_and_explicit_subflag_overrides', () => {
    const aliases = {
      tactics: 'enableTactics', bid: 'enableBid', bayesian: 'enableBayesian',
      equivTt: 'enableEquivTt', endgamePimc: 'enablePimc', midPimc: 'enableMidPimc'
    };
    const defaults = resolveStage90Flags({}, {});
    for (const [key, value] of Object.entries(DEFAULT_AI_FLAGS)) {
      assert.strictEqual(defaults[aliases[key] || key], value, `${key} 应读取锁定默认值`);
    }
    const subKeys = Object.keys(DEFAULT_AI_FLAGS).filter(key => key.startsWith('tactics') && key !== 'tactics');
    for (const tactics of [false, true]) {
      const inherited = resolveStage90Flags({}, { aiFlags: { tactics } });
      for (const key of subKeys) {
        assert.strictEqual(inherited[key], DEFAULT_AI_FLAGS[key], `${key} 不应继承 tactics=${tactics}`);
        const value = !DEFAULT_AI_FLAGS[key];
        assert.strictEqual(resolveStage90Flags({}, { aiFlags: { tactics, [key]: value } })[key], value);
        assert.strictEqual(resolveStage90Flags({ aiFlags: { [key]: value } }, {})[key], value);
      }
    }
  });
  test('test_ai_flags_mid_pimc_decoupled_from_endgame', () => {
    assert.strictEqual(hintAi.DEFAULT_AI_FLAGS.endgamePimc, false, '默认 endgamePimc 保持 false');
    assert.strictEqual(hintAi.DEFAULT_AI_FLAGS.midPimc, false, '默认 midPimc 保持 false');
    const found = findMidPimcPosition();
    assert.ok(found, '应能确定性定位到中局 PIMC 可出解的 9-14 手局面');
    const { gs, player, baseOpts, flagsOn } = found;
    const flagsOff = { ...flagsOn, midPimc: false };

    // 解耦验证：endgamePimc=false 时仅凭 midPimc=true 也能进入中局 PIMC
    const onRes = bot.getHintCards(player, gs, { ...baseOpts, aiFlags: flagsOn });
    assert.ok(onRes.analysis, 'midPimc=true 应返回 analysis');
    assert.strictEqual(onRes.analysis.pimcMode, 'mid', `aiFlags={endgamePimc:false,midPimc:true} 应进入 mid PIMC，实际 pimcMode=${onRes.analysis.pimcMode}`);
    assert.ok(Array.isArray(onRes.cardIds) && onRes.cardIds.length > 0, 'midPimc=true 返回合法 cardIds');

    // midPimc=false 时不得进入中局 PIMC
    const offRes = bot.getHintCards(player, gs, { ...baseOpts, aiFlags: flagsOff });
    assert.ok(offRes.analysis, 'midPimc=false 应返回 analysis');
    assert.notStrictEqual(offRes.analysis.pimcMode, 'mid', 'aiFlags={endgamePimc:false,midPimc:false} 不得进入 mid PIMC');

    // 默认 DEFAULT_AI_FLAGS（endgamePimc:false, midPimc:false）与显式 off 行为一致
    const defRes = bot.getHintCards(player, gs, { ...baseOpts });
    assert.notStrictEqual(defRes.analysis && defRes.analysis.pimcMode, 'mid', '默认配置不得进入 mid PIMC（默认行为不变）');
    assert.deepStrictEqual(defRes.cardIds, offRes.cardIds, '默认配置与显式 midPimc=false 决策一致');
    assert.notDeepStrictEqual(onRes.cardIds, offRes.cardIds, '中局 PIMC 开启与关闭在该局面决策应不同（证明路径确实生效）');
  });
}

if (require.main === module) {
  let passed = 0;
  console.log('\n=== ai-flags.test.js ===');
  runFlagsTests((name, fn) => {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  });
  console.log(`\nai-flags.test.js 完成: 通过 ${passed} 项\n`);
}

module.exports = { run: runFlagsTests };
