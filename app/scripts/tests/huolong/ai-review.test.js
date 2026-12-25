/**
 * Stage 93 验收前修复：ai-review.js 紧凑 {s,v} 牌还原 + 闲家防作弊隔离单测
 * 独立运行：node app/scripts/tests/huolong/ai-review.test.js
 * 被统一入口 auto-discovered：导出 run(test)
 */
'use strict';
const assert = require('assert');
const rules = require('../../../games/huolong/rules');
const replayStore = require('../../../games/huolong/replay-store');
const aiReview = require('../../../games/huolong/ai-review');

function buildFullAndCompactReplays() {
  const deck = rules.createDeck();
  const hands = [
    deck.slice(0, 39),
    deck.slice(39, 78),
    deck.slice(78, 117),
    deck.slice(117, 156)
  ];
  const bottom = deck.slice(156, 162);

  // 确保底牌包含一张大王、一张小王，覆盖大小王还原路径
  const ensureCardInBottom = (predicate) => {
    if (bottom.some(predicate)) return;
    const idx = hands[0].findIndex(predicate);
    if (idx >= 0) {
      const tmp = bottom[0];
      bottom[0] = hands[0][idx];
      hands[0][idx] = tmp;
    }
  };
  ensureCardInBottom((c) => c && c.jokerType === 'big');
  ensureCardInBottom((c) => c && c.jokerType === 'small');

  const fullReplay = {
    version: 1,
    players: [0, 1, 2, 3].map((s) => ({ seat: s, name: `P${s}`, isBot: true })),
    bankerSeat: 0,
    trumpSuit: 'heart',
    trumpRank: '2',
    bottomCards: bottom,
    initialHands: hands,
    tricks: [0, 1, 2].map((ti) => ({
      index: ti,
      leader: 0,
      plays: [0, 1, 2, 3].map((s) => ({ seat: s, cards: [hands[s][ti]] })),
      winner: 0,
      trickPoints: 0,
      idleScoreAfter: 0
    })),
    settlement: { idleScore: 0, bottomPoints: 0, bottomMult: 1, bankerWin: true, levelDelta: 1 }
  };

  const compactReplay = {
    ...fullReplay,
    bottomCards: fullReplay.bottomCards.map(replayStore.cardToCompact),
    initialHands: fullReplay.initialHands.map((h) => h.map(replayStore.cardToCompact)),
    tricks: fullReplay.tricks.map((t) => ({
      ...t,
      plays: t.plays.map((p) => ({
        seat: p.seat,
        cards: p.cards.map(replayStore.cardToCompact)
      }))
    }))
  };

  return { fullReplay, compactReplay };
}

function runAiReviewTests(test) {
  test('test_ai_review_normalize_compact_and_jokers', () => {
    const { fullReplay, compactReplay } = buildFullAndCompactReplays();
    const norm = aiReview.normalizeReplayData(compactReplay);

    // 完整对象应保留原有 id
    const fullNorm = aiReview.normalizeReplayData(fullReplay);
    assert.strictEqual(fullNorm.initialHands[0][0].id, fullReplay.initialHands[0][0].id, '完整牌对象不得丢失 id');

    // 紧凑 {s,v} 还原后的常规牌与分数牌
    const sample10 = aiReview.normalizeReplayData({
      bottomCards: [{ s: 'heart', v: '10' }, { s: 'joker', v: 'BJ' }, { s: 'joker', v: 'SJ' }],
      initialHands: [[], [], [], []],
      tricks: []
    });
    assert.strictEqual(sample10.bottomCards[0].suit, 'heart');
    assert.strictEqual(sample10.bottomCards[0].value, '10');
    assert.strictEqual(sample10.bottomCards[0].score, 10);
    assert.strictEqual(sample10.bottomCards[0].isJoker, false);
    assert.ok(sample10.bottomCards[0].id, '还原牌应带非空 id');

    assert.strictEqual(sample10.bottomCards[1].suit, 'joker');
    assert.strictEqual(sample10.bottomCards[1].value, 'BJ');
    assert.strictEqual(sample10.bottomCards[1].isJoker, true);
    assert.strictEqual(sample10.bottomCards[1].jokerType, 'big');
    assert.strictEqual(sample10.bottomCards[1].score, 0);

    assert.strictEqual(sample10.bottomCards[2].suit, 'joker');
    assert.strictEqual(sample10.bottomCards[2].value, 'SJ');
    assert.strictEqual(sample10.bottomCards[2].isJoker, true);
    assert.strictEqual(sample10.bottomCards[2].jokerType, 'small');
    assert.strictEqual(sample10.bottomCards[2].score, 0);

    // 嵌套字段 initialHands / bottomCards / tricks[].plays[].cards 均已还原
    assert.strictEqual(norm.bottomCards.length, 6);
    norm.bottomCards.forEach((c) => {
      assert.ok(c.suit && c.value && c.id, 'bottomCards 应完整还原 suit/value/id');
    });
    norm.initialHands.forEach((hand) => {
      assert.strictEqual(hand.length, 39);
      hand.forEach((c) => assert.ok(c.suit && c.value && c.id, 'initialHands 应完整还原 suit/value/id'));
    });
    norm.tricks.forEach((t) => {
      t.plays.forEach((p) => {
        p.cards.forEach((c) => assert.ok(c.suit && c.value && c.id, 'tricks.plays.cards 应完整还原 suit/value/id'));
      });
    });
  });

  test('test_ai_review_compact_matches_full_step_and_summary', () => {
    const { fullReplay, compactReplay } = buildFullAndCompactReplays();

    const stepFull = aiReview.analyzeStep({ replayData: fullReplay, seat: 1, trickIndex: 0, playIndex: 1 });
    const stepCompact = aiReview.analyzeStep({ replayData: compactReplay, seat: 1, trickIndex: 0, playIndex: 1 });

    assert.ok(stepFull.delta > 0, `基准完整对象场景 delta 应大于 0，实际=${stepFull.delta}`);
    assert.strictEqual(stepCompact.delta, stepFull.delta, `紧凑 {s,v} delta 应与完整对象一致 (${stepCompact.delta} vs ${stepFull.delta})`);
    assert.strictEqual(stepCompact.grade, stepFull.grade, '紧凑 {s,v} grade 应与完整对象一致');
    assert.strictEqual(stepCompact.tag, stepFull.tag, '紧凑 {s,v} tag 应与完整对象一致');
    assert.strictEqual(stepCompact.bestCards.length, stepFull.bestCards.length);
    assert.strictEqual(stepCompact.actualCards.length, stepFull.actualCards.length);

    const sumFull = aiReview.analyzeSummary({ replayData: fullReplay, seat: 1 });
    const sumCompact = aiReview.analyzeSummary({ replayData: compactReplay, seat: 1 });

    assert.strictEqual(sumCompact.totalMoves, sumFull.totalMoves, 'summary totalMoves 应一致');
    assert.strictEqual(sumCompact.blunders, sumFull.blunders, 'summary blunders 应一致');
    assert.strictEqual(sumCompact.mistakes, sumFull.mistakes, 'summary mistakes 应一致');
    assert.strictEqual(sumCompact.keyMoments.length, sumFull.keyMoments.length, 'summary keyMoments 数量应一致');
    for (let i = 0; i < sumFull.keyMoments.length; i++) {
      assert.strictEqual(sumCompact.keyMoments[i].trickIndex, sumFull.keyMoments[i].trickIndex);
      assert.strictEqual(sumCompact.keyMoments[i].playIndex, sumFull.keyMoments[i].playIndex);
      assert.strictEqual(sumCompact.keyMoments[i].delta, sumFull.keyMoments[i].delta);
      assert.strictEqual(sumCompact.keyMoments[i].grade, sumFull.keyMoments[i].grade);
    }
  });

  test('test_ai_review_idle_view_hides_bottom_cards', () => {
    const { fullReplay, compactReplay } = buildFullAndCompactReplays();

    // 庄家视角可看到完整还原后的底牌
    const bankerView = aiReview.buildPositionView(compactReplay, 0, 0, 0);
    assert.ok(Array.isArray(bankerView.gs.bottomCards) && bankerView.gs.bottomCards.length === 6, '庄家视角应能看到 6 张已还原底牌');
    bankerView.gs.bottomCards.forEach((c) => assert.ok(c.suit && c.value && c.id));
    assert.ok(bankerView.gs.bottomBigJokers >= 1, '庄家视角应准确统计底牌大王数');

    // 闲家视角严禁泄露真实 bottomCards（完整与紧凑两种格式均须隔离）
    for (const [label, data] of [['full', fullReplay], ['compact', compactReplay]]) {
      const idleView = aiReview.buildPositionView(data, 1, 0, 1);
      assert.strictEqual(idleView.gs.bottomCards, null, `${label} 闲家视角 gs.bottomCards 必须为 null`);
      assert.strictEqual(idleView.gs.bottomBigJokers, 0, `${label} 闲家视角 gs.bottomBigJokers 必须为 0`);
    }
  });
}

if (require.main === module) {
  let passed = 0;
  console.log('\n=== ai-review.test.js ===');
  runAiReviewTests((name, fn) => {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  });
  console.log(`\nai-review.test.js 完成: 通过 ${passed} 项\n`);
}

module.exports = { run: runAiReviewTests };
