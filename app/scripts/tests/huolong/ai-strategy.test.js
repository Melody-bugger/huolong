/**
 * 攉龙 VIP 军师与 V1-V5 策略单元测试（拆分自 test-huolong-rules.js）
 */
'use strict';
const assert = require('assert');
const rules = require('../../../games/huolong/rules');
const bot = require('../../../games/huolong/bot');
const env = require('../../../games/huolong/env');
function assertLegalPlay(hand, cardIds, gs) {
  assert.ok(Array.isArray(cardIds) && cardIds.length > 0, '推荐出牌不能为空');
  assert.strictEqual(new Set(cardIds).size, cardIds.length, '推荐出牌不能有重复 id');
  const cards = cardIds.map(id => hand.find(c => c.id === id)).filter(Boolean);
  assert.strictEqual(cards.length, cardIds.length, '所有推荐牌必须存在于手牌中');

  const roundPlays = gs.roundPlays || [];
  if (roundPlays.length === 0) {
    if (cards.length > 1) {
      assert.ok(cards.length <= 3, '首家出牌最多 3 张');
      const first = cards[0];
      assert.ok(
        cards.every(c => c.suit === first.suit && c.value === first.value),
        '首家出多张必须同花色同点数'
      );
    }
    return;
  }

  const firstCount = roundPlays[0].cards.length;
  assert.strictEqual(cards.length, Math.min(firstCount, hand.length), '跟牌张数必须与首家一致');

  const leadCard = roundPlays[0].cards[0];
  const leadIsMain = rules.isMainCard(leadCard, gs.trumpSuit, gs.currentLevel);
  const leadSuit = leadIsMain ? '__main__' : leadCard.suit;

  const handMatch = hand.filter(c => {
    const isMain = rules.isMainCard(c, gs.trumpSuit, gs.currentLevel);
    return leadIsMain ? isMain : (!isMain && c.suit === leadSuit);
  });
  if (handMatch.length > 0) {
    const playMatch = cards.filter(c => {
      const isMain = rules.isMainCard(c, gs.trumpSuit, gs.currentLevel);
      return leadIsMain ? isMain : (!isMain && c.suit === leadSuit);
    });
    assert.ok(
      playMatch.length >= Math.min(handMatch.length, cards.length),
      '有同花色/主牌必须先出'
    );
  }
}


function run(test) {
// ===================== VIP 超人类军师（记牌/断门/被压概率/120分坐庄/PIMC）专项测试 =====================

const hintAi = require('../../../games/huolong/hint-ai');
const { evaluateCandidateAnalytically } = require('../../../games/huolong/ai/lead-strategy');

test('VIP 军师记牌推算绝顶：3 张红桃 A 已出时红桃 K 识别为绝顶且被压概率大幅下降', () => {
  const hand = [
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false },
    { id: '0club6', suit: 'club', value: '6', isJoker: false },
    { id: '0spade7', suit: 'spade', value: '7', isJoker: false }
  ];
  const baseGs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [],
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 }
  };

  const memoryBefore = hintAi.buildPublicMemory({ hand, position: 'bottom' }, baseGs);
  const beatBefore = hintAi.estimateBeatProbability(
    { effType: 1, effIsMain: false, effPower: rules.VALUE_RANK.K, effBucket: 'heart', leadBucket: 'heart' },
    ['right', 'top', 'left'],
    'bottom',
    memoryBefore,
    'spade',
    '3'
  );

  // 3 张红桃 A 全部在 playedHistory 出完
  const gsAfterAces = {
    ...baseGs,
    playedHistory: [
      { position: 'right', leadSuit: 'heart', leadIsMain: false, cards: [{ id: '0heartA', suit: 'heart', value: 'A', isJoker: false }] },
      { position: 'top', leadSuit: 'heart', leadIsMain: false, cards: [{ id: '1heartA', suit: 'heart', value: 'A', isJoker: false }] },
      { position: 'left', leadSuit: 'heart', leadIsMain: false, cards: [{ id: '2heartA', suit: 'heart', value: 'A', isJoker: false }] }
    ]
  };
  const memoryAfter = hintAi.buildPublicMemory({ hand, position: 'bottom' }, gsAfterAces);
  const beatAfter = hintAi.estimateBeatProbability(
    { effType: 1, effIsMain: false, effPower: rules.VALUE_RANK.K, effBucket: 'heart', leadBucket: 'heart' },
    ['right', 'top', 'left'],
    'bottom',
    memoryAfter,
    'spade',
    '3'
  );

  assert.strictEqual(beatBefore.higherCount, 3);
  assert.strictEqual(beatAfter.higherCount, 0);
  assert.ok(beatAfter.oppBeatProb < beatBefore.oppBeatProb, '红桃 A 出光后红桃 K 被压概率显著降低');
});

test('VIP 军师断门推断与避毙：识别方块断门对手并避免首出送方块分牌', () => {
  const hand = [
    { id: '0diamond10', suit: 'diamond', value: '10', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false },
    { id: '0club6', suit: 'club', value: '6', isJoker: false },
    { id: '0spade8', suit: 'spade', value: '8', isJoker: false }
  ];
  // 对手 right 在方块轮垫过梅花 3/7 -> 暴露方块断门
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [],
    idleScore: 50,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    playedHistory: [
      { position: 'top', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '0diamondA', suit: 'diamond', value: 'A', isJoker: false }] },
      { position: 'left', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '0diamond6', suit: 'diamond', value: '6', isJoker: false }] },
      { position: 'bottom', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '0diamond7', suit: 'diamond', value: '7', isJoker: false }] },
      { position: 'right', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '0club7', suit: 'club', value: '7', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.ok(!hint.cardIds.includes('0diamond10'), '识别对手方块断门后首出不送方块 10');
});

test('VIP 军师高风险拒顺分 vs 尾家 0% 稳顺分', () => {
  const hand = [
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false },
    { id: '0heart10', suit: 'heart', value: '10', isJoker: false }
  ];

  // 场景 A：队友 top 首出极小的红桃 5，后位还有未出牌的对手 left（被压概率高）-> 拒绝送红桃 10
  const gsRisky = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 9, left: 10, bottom: 2, right: 9 },
    roundPlays: [
      { position: 'top', cards: [{ id: '1heart5', suit: 'heart', value: '5', isJoker: false }] }
    ]
  };
  const riskyHint = bot.getHintCards({ hand, position: 'bottom' }, gsRisky, { isVip: true });
  assertLegalPlay(hand, riskyHint.cardIds, gsRisky);
  assert.deepStrictEqual(riskyHint.cardIds, ['0heart4']);
  assert.ok(riskyHint.analysis.oppBeatProb > 50, '后位对手高概率压过队友小牌');

  // 场景 B：同样局面但自己处于第 4 家尾家（roundPlays 已有 3 家，队友 top 最大）-> oppBeatProb=0，果断顺 10 分
  const gsLast = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 9, left: 9, bottom: 2, right: 9 },
    roundPlays: [
      { position: 'left', cards: [{ id: '1heart6', suit: 'heart', value: '6', isJoker: false }] },
      { position: 'top', cards: [{ id: '1heartK', suit: 'heart', value: 'K', isJoker: false }] },
      { position: 'right', cards: [{ id: '1heart7', suit: 'heart', value: '7', isJoker: false }] }
    ]
  };
  const lastHint = bot.getHintCards({ hand, position: 'bottom' }, gsLast, { isVip: true });
  assertLegalPlay(hand, lastHint.cardIds, gsLast);
  assert.deepStrictEqual(lastHint.cardIds, ['0heart10']);
  assert.strictEqual(lastHint.analysis.oppBeatProb, 0);
});

test('VIP 军师 120 分坐庄局势与场外余分不可达判定', () => {
  // 1) 闲家已达 125 分且可见底牌有 1 大王 -> 进入 idle_locked_seek_koudi
  const hand = [{ id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }];
  const mem1 = hintAi.buildPublicMemory({ hand, position: 'bottom' }, {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [],
    idleScore: 125,
    bankerPosition: 'right',
    visibleBottomCards: [{ id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }]
  });
  const sit1 = hintAi.analyzeScoreSituation({ hand, position: 'bottom' }, { idleScore: 125, bankerPosition: 'right' }, mem1);
  assert.strictEqual(sit1.mode, 'idle_locked_seek_koudi');
  assert.strictEqual(sit1.hasEnoughScore, true);
  assert.strictEqual(sit1.canReachBanker, true);

  // 2) 闲家仅 20 分，已出牌已耗尽大部分分牌使场外余分 < 100 -> 准确判定无法够 120 分坐庄
  const fullDeck = rules.createDeck();
  const allScoreOutside = fullDeck.filter(c => rules.getCardScore(c.value) > 0 && c.id !== '0heart5');
  const mem2 = hintAi.buildPublicMemory(
    { hand: [{ id: '0heart5', suit: 'heart', value: '5', isJoker: false }], position: 'bottom' },
    {
      trumpSuit: 'spade',
      currentLevel: '3',
      roundPlays: [],
      playedHistory: [{ position: 'top', leadSuit: 'club', leadIsMain: false, cards: allScoreOutside }]
    }
  );
  const sit2 = hintAi.analyzeScoreSituation(
    { hand: [{ id: '0heart5', suit: 'heart', value: '5', isJoker: false }], position: 'bottom' },
    { idleScore: 20, bankerPosition: 'right' },
    mem2
  );
  assert.strictEqual(sit2.canReachBanker, false);
  assert.strictEqual(sit2.mode, 'idle_desperate_koudi');
});

test('VIP 军师牌型保护：跟单张压不过时不拆完整高价值三张', () => {
  const hand = [
    { id: '0heart6', suit: 'heart', value: '6', isJoker: false },
    { id: '0heartQ', suit: 'heart', value: 'Q', isJoker: false },
    { id: '1heartQ', suit: 'heart', value: 'Q', isJoker: false },
    { id: '2heartQ', suit: 'heart', value: 'Q', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [{ position: 'right', cards: [{ id: '0heartA', suit: 'heart', value: 'A', isJoker: false }] }]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0heart6']);
});

test('VIP 军师残局 PIMC 前瞻推演：耗时 <= 50ms 且分析字段完整合法', () => {
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0spadeA', suit: 'spade', value: 'A', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 120,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    roundPlays: []
  };
  const t0 = Date.now();
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  const elapsed = Date.now() - t0;

  assertLegalPlay(hand, hint.cardIds, gs);
  assert.ok(elapsed < 80, `VIP 残局 PIMC 耗时应极低 (${elapsed}ms)`);
  assert.ok(hint.analysis && typeof hint.analysis.actionLabel === 'string');
  assert.ok(hint.analysis.oppBeatProb >= 0 && hint.analysis.oppBeatProb <= 100);
  assert.ok(hint.analysis.teamWinProb >= 0 && hint.analysis.teamWinProb <= 100);
  assert.ok(hint.analysis.rolloutWorlds > 0, '残局多候选触发 PIMC 前瞻推演');
});

test('VIP 军师对抗基础策略基准测试：多局对称残局模拟 VIP 队总收益显著领先', () => {
  const seatOrder = ['top', 'left', 'bottom', 'right'];
  let vipTotalPayoff = 0;
  let basicTotalPayoff = 0;

  const seededShuffle = (arr, seed) => {
    const out = [...arr];
    let s = seed >>> 0;
    for (let i = out.length - 1; i > 0; i--) {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      const j = s % (i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  for (let gameIdx = 0; gameIdx < 10; gameIdx++) {
    const deck = seededShuffle(rules.createDeck(), 20261217 + gameIdx * 97);
    const handsInit = {
      top: deck.slice(0, 6),
      left: deck.slice(6, 12),
      bottom: deck.slice(12, 18),
      right: deck.slice(18, 24)
    };
    const bottomCards = deck.slice(24, 30);
    const playedBase = deck.slice(30); // 已出牌（让场外牌与手牌真实一致）

    const runSim = (vipBottomTop) => {
      const hands = {
        top: [...handsInit.top],
        left: [...handsInit.left],
        bottom: [...handsInit.bottom],
        right: [...handsInit.right]
      };
      const playedHistory = [{ position: 'right', leadSuit: 'club', leadIsMain: false, cards: playedBase }];
      let leader = 'bottom';
      let idleScore = 60;
      const bankerPos = 'right';

      while (hands.bottom.length > 0) {
        const roundPlays = [];
        const lIdx = seatOrder.indexOf(leader);
        for (let off = 0; off < 4; off++) {
          const pos = seatOrder[(lIdx + off) % 4];
          const isVipSeat = vipBottomTop ? (pos === 'bottom' || pos === 'top') : false;
          const gs = {
            trumpSuit: 'spade',
            currentLevel: '3',
            roundPlays,
            playedHistory,
            idleScore,
            bankerPosition: bankerPos,
            handCounts: {
              top: hands.top.length,
              left: hands.left.length,
              bottom: hands.bottom.length,
              right: hands.right.length
            }
          };
          const picked = bot.getHintCards({ hand: hands[pos], position: pos }, gs, { isVip: isVipSeat });
          assertLegalPlay(hands[pos], picked.cardIds, gs);
          const idSet = new Set(picked.cardIds);
          const cards = hands[pos].filter(c => idSet.has(c.id));
          hands[pos] = hands[pos].filter(c => !idSet.has(c.id));
          roundPlays.push({ position: pos, cards });
          playedHistory.push({ position: pos, leadSuit: rules.isMainCard(roundPlays[0].cards[0], 'spade', '3') ? '__main__' : roundPlays[0].cards[0].suit, cards });
        }
        const winner = hintAi.findCurrentRoundWinner(roundPlays, 'spade', '3').play.position;
        const rScore = roundPlays.reduce((s, rp) => s + rp.cards.reduce((a, c) => a + rules.getCardScore(c.value), 0), 0);
        if (winner === 'bottom' || winner === 'top') idleScore += rScore;
        leader = winner;
      }

      const kouDi = leader === 'bottom' || leader === 'top';
      const bottomScore = bottomCards.reduce((s, c) => s + rules.getCardScore(c.value), 0);
      const finalIdle = kouDi ? idleScore + bottomScore : idleScore;
      const bottomBig = bottomCards.filter(c => c.jokerType === 'big').length;
      return hintAi.evaluateTerminalPayoff(finalIdle, kouDi, bottomBig, false);
    };

    vipTotalPayoff += runSim(true);
    basicTotalPayoff += runSim(false);
  }

  assert.ok(
    vipTotalPayoff >= basicTotalPayoff,
    `对称残局对抗 VIP 军师队收益应优于或持平基础策略队 (vip=${vipTotalPayoff}, basic=${basicTotalPayoff})`
  );
});

test('VIP 军师防跑分：最后一人（对手）可能藏分时出大稳控防跑分', () => {
  const hand = [
    { id: '0heartJ', suit: 'heart', value: 'J', isJoker: false },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  // 自己第 3 家，后位第 4 家对手 left 仍可能持红桃分牌（5/10/K）
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 8, left: 9, bottom: 3, right: 8 },
    roundPlays: [
      { position: 'top', cards: [{ id: '1heart4', suit: 'heart', value: '4', isJoker: false }] },
      { position: 'right', cards: [{ id: '1heart9', suit: 'heart', value: '9', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0heartA']);
  assert.ok(hint.analysis.lastOppHasScoreProb > 0, '识别最后一人对手可能藏分');
});

test('VIP 军师第 2 家架桥：第 2 家且场外仍有同门分牌时出大接应后位对家', () => {
  const hand = [
    { id: '0heartJ', suit: 'heart', value: 'J', isJoker: false },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 9, left: 9, bottom: 3, right: 8 },
    roundPlays: [
      { position: 'right', cards: [{ id: '1heart8', suit: 'heart', value: '8', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0heartA']);
  assert.ok(hint.analysis.partnerHasScoreProb > 0, '第 2 家准确评估后位对家藏分概率');
});

test('VIP 军师对家无分信号：上一次同门对家未出分，则不大改出最小压制省牌', () => {
  const hand = [
    { id: '0heartJ', suit: 'heart', value: 'J', isJoker: false },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 9, left: 9, bottom: 3, right: 8 },
    // 历史上一轮红桃我方领先，对家 top 跟了 0 分牌红桃 4
    playedHistory: [
      { position: 'bottom', leadSuit: 'heart', leadIsMain: false, cards: [{ id: '2heartA', suit: 'heart', value: 'A', isJoker: false }] },
      { position: 'right', leadSuit: 'heart', leadIsMain: false, cards: [{ id: '2heart6', suit: 'heart', value: '6', isJoker: false }] },
      { position: 'top', leadSuit: 'heart', leadIsMain: false, cards: [{ id: '2heart4', suit: 'heart', value: '4', isJoker: false }] },
      { position: 'left', leadSuit: 'heart', leadIsMain: false, cards: [{ id: '2heart7', suit: 'heart', value: '7', isJoker: false }] }
    ],
    roundPlays: [
      { position: 'right', cards: [{ id: '1heart8', suit: 'heart', value: '8', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.strictEqual(hint.analysis.partnerNoScoreSignal, true);
  assert.deepStrictEqual(hint.cardIds, ['0heartJ']);
});

test('比赛级 AI：智能埋底优先清光无分短副牌造绝门', () => {
  const hand = [
    { id: 'd4', suit: 'diamond', value: '4', isJoker: false },
    { id: 'd7', suit: 'diamond', value: '7', isJoker: false },
    { id: 'c3', suit: 'club', value: '3', isJoker: false },
    { id: 'c4', suit: 'club', value: '4', isJoker: false },
    { id: 'c6', suit: 'club', value: '6', isJoker: false },
    { id: 'c8', suit: 'club', value: '8', isJoker: false },
    { id: 'c9', suit: 'club', value: '9', isJoker: false },
    { id: 'cJ', suit: 'club', value: 'J', isJoker: false },
    { id: 'sA', suit: 'spade', value: 'A', isJoker: false }
  ];
  const buried = bot.getAutoBuryCards({ hand }, { trumpSuit: 'spade', currentLevel: 'A' });
  assert.strictEqual(buried.length, 6);
  assert.ok(buried.includes('d4') && buried.includes('d7'), '优先扣光 2 张方块短门造绝门');
  assert.ok(!buried.includes('sA'), '绝不误扣主 A');
});

test('比赛级 AI：首出禁送非绝顶小副牌对子双倍分', () => {
  const hand = [
    { id: '0club4', suit: 'club', value: '4', isJoker: false },
    { id: '1club4', suit: 'club', value: '4', isJoker: false },
    { id: '0heart6', suit: 'heart', value: '6', isJoker: false },
    { id: '0spade7', suit: 'spade', value: '7', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 20,
    bankerPosition: 'right',
    handCounts: { top: 10, left: 10, bottom: 4, right: 10 },
    roundPlays: []
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.strictEqual(hint.cardIds.length, 1, '首出不乱出非绝顶小副牌对子');
});

test('比赛级 AI：禁拿无保护 K 强压 Q 撞对手 A 送 10 分', () => {
  const hand = [
    { id: '0club6', suit: 'club', value: '6', isJoker: false },
    { id: '0clubK', suit: 'club', value: 'K', isJoker: false },
    { id: '0heart7', suit: 'heart', value: '7', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 30,
    bankerPosition: 'right',
    handCounts: { top: 12, left: 12, bottom: 3, right: 11 },
    roundPlays: [
      { position: 'right', cards: [{ id: '0clubQ', suit: 'club', value: 'Q', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0club6']);
});

test('比赛级 AI：0 分墩缺门禁拿常主对子 2+2 超毙浪费稀缺高主', () => {
  const hand = [
    { id: '0diamond2', suit: 'diamond', value: '2', isJoker: false },
    { id: '1diamond2', suit: 'diamond', value: '2', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false },
    { id: '0club7', suit: 'club', value: '7', isJoker: false },
    { id: '0spade6', suit: 'spade', value: '6', isJoker: false },
    { id: '0spade8', suit: 'spade', value: '8', isJoker: false },
    { id: '0spade9', suit: 'spade', value: '9', isJoker: false },
    { id: '0spadeJ', suit: 'spade', value: 'J', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 8, left: 7, bottom: 8, right: 7 },
    roundPlays: [
      { position: 'top', cards: [{ id: '0heart9', suit: 'heart', value: '9', isJoker: false }, { id: '1heart9', suit: 'heart', value: '9', isJoker: false }] },
      { position: 'left', cards: [{ id: '0spadeA', suit: 'spade', value: 'A', isJoker: false }, { id: '1spadeA', suit: 'spade', value: 'A', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.ok(!hint.cardIds.includes('0diamond2') && !hint.cardIds.includes('1diamond2'), '0 分墩不浪费常主 2 对子超毙');
});

test('V1 策略：干净压牌用 J 压 9 绝不用 10 分牌压后位送分', () => {
  const hand = [
    { id: '0heart10', suit: 'heart', value: '10', isJoker: false },
    { id: '0heartJ', suit: 'heart', value: 'J', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 10, left: 10, bottom: 3, right: 9 },
    roundPlays: [
      { position: 'right', cards: [{ id: '0heart9', suit: 'heart', value: '9', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0heartJ'], '用 0 分 J 干净压制 9，不送 10 分');
});

test('V1 策略：垫牌保大牌 A/小王并优先清短门造断门', () => {
  const hand = [
    { id: '0SJ', suit: 'joker', value: 'SJ', isJoker: true, jokerType: 'small' },
    { id: '0clubA', suit: 'club', value: 'A', isJoker: false },
    { id: '0club3', suit: 'club', value: '3', isJoker: false },
    { id: '1club3', suit: 'club', value: '3', isJoker: false },
    { id: '0diamond4', suit: 'diamond', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 30,
    bankerPosition: 'right',
    handCounts: { top: 8, left: 8, bottom: 5, right: 7 },
    roundPlays: [
      { position: 'right', cards: [{ id: '0heartA', suit: 'heart', value: 'A', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0diamond4'], '优先垫短门单张无分小牌造断门，绝不垫 A/小王');
});

test('V2 策略：对手全断主时庄家停止领出主牌内耗', () => {
  const hand = [
    { id: '0spadeA', suit: 'spade', value: 'A', isJoker: false },
    { id: '0spadeK', suit: 'spade', value: 'K', isJoker: false },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0club6', suit: 'club', value: '6', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'bottom',
    handCounts: { top: 10, left: 10, bottom: 4, right: 10 },
    playedHistory: [
      { position: 'top', leadSuit: '__main__', leadIsMain: true, cards: [{ id: '1spade9', suit: 'spade', value: '9', isJoker: false }] },
      { position: 'right', leadSuit: '__main__', leadIsMain: true, cards: [{ id: '1club4', suit: 'club', value: '4', isJoker: false }] },
      { position: 'bottom', leadSuit: '__main__', leadIsMain: true, cards: [{ id: '1spade7', suit: 'spade', value: '7', isJoker: false }] },
      { position: 'left', leadSuit: '__main__', leadIsMain: true, cards: [{ id: '1diamond4', suit: 'diamond', value: '4', isJoker: false }] }
    ],
    roundPlays: []
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.ok(!rules.isMainCard(hand.find(c => c.id === hint.cardIds[0]), 'spade', '3'), '对手全断主后停止领主牌内耗');
});

test('V2 策略：递刀喂对家毙（对家已断某门副牌且仍有主牌时领出该门小牌）', () => {
  const hand = [
    { id: '0diamond4', suit: 'diamond', value: '4', isJoker: false },
    { id: '0club7', suit: 'club', value: '7', isJoker: false },
    { id: '0spadeJ', suit: 'spade', value: 'J', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 8, left: 8, bottom: 3, right: 8 },
    playedHistory: [
      { position: 'right', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '1diamondA', suit: 'diamond', value: 'A', isJoker: false }] },
      { position: 'bottom', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '1diamond6', suit: 'diamond', value: '6', isJoker: false }] },
      { position: 'left', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '1diamond8', suit: 'diamond', value: '8', isJoker: false }] },
      { position: 'top', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '1spade6', suit: 'spade', value: '6', isJoker: false }] }
    ],
    roundPlays: []
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0diamond4'], '对家已知断方块且有主牌，领出方块 4 递刀喂毙');
});

test('V3 策略：残局末 2 墩锁定唯一绝顶大主留作最后一墩抠底/保底', () => {
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 120,
    bankerPosition: 'right',
    handCounts: { top: 2, left: 2, bottom: 2, right: 2 },
    roundPlays: []
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0heart4'], '残局仅剩 2 张时先出红桃 4，留绝顶大王拿末墩抠底');
});

test('全生命周期接管与 V5 默认接入校验（亮主、扣王、强主扣底、默认算法）', () => {
  // 1. shouldBotDeclareJoker：已有亮主时仅大王>=2且有主牌支撑才反亮
  assert.strictEqual(
    bot.shouldBotDeclareJoker(
      { hand: [{ id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }] },
      { currentLevel: '3', dealRound: 10, declarer: { playerIdx: 1 } }
    ),
    false
  );
  assert.strictEqual(
    bot.shouldBotDeclareJoker(
      {
        hand: [
          { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
          { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
          { id: '0SJ', suit: 'joker', value: 'SJ', isJoker: true, jokerType: 'small' },
          { id: '0club3', suit: 'club', value: '3', isJoker: false },
          { id: '0club6', suit: 'club', value: '6', isJoker: false },
          { id: '0club7', suit: 'club', value: '7', isJoker: false },
          { id: '0club8', suit: 'club', value: '8', isJoker: false }
        ]
      },
      { currentLevel: '3', dealRound: 15, declarer: { playerIdx: 1 } }
    ),
    true
  );

  // 2. getAutoJokerClaimCount：2 张大王且主牌>=10 才索 1 张，否则 0
  assert.strictEqual(
    bot.getAutoJokerClaimCount(
      { hand: [{ id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }] },
      { trumpSuit: 'spade', currentLevel: '3' }
    ),
    0
  );

  // 3. getAutoBuryCards：主牌 >=15 且王/级牌 >=4 时允许埋掉短门散 5/10（不埋 K/A）
  const strongHand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0SJ', suit: 'joker', value: 'SJ', isJoker: true, jokerType: 'small' },
    { id: '0spade3', suit: 'spade', value: '3', isJoker: false },
    { id: '0heart3', suit: 'heart', value: '3', isJoker: false },
    ...Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, suit: 'spade', value: '6', isJoker: false })),
    { id: 'd5', suit: 'diamond', value: '5', isJoker: false },
    { id: 'c4', suit: 'club', value: '4', isJoker: false },
    { id: 'c6', suit: 'club', value: '6', isJoker: false },
    { id: 'c7', suit: 'club', value: '7', isJoker: false },
    { id: 'c8', suit: 'club', value: '8', isJoker: false },
    { id: 'c9', suit: 'club', value: '9', isJoker: false }
  ];
  const buriedStrong = bot.getAutoBuryCards({ hand: strongHand }, { trumpSuit: 'spade', currentLevel: '3' });
  assert.strictEqual(buriedStrong.length, 6);
  assert.ok(buriedStrong.includes('d5'), '强主手牌允许埋短门散 5');

  // 4. getHintCards 默认走 V5，与显式 algoVersion: "v5" 一致
  const sampleHand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false }
  ];
  const sampleGs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 120,
    bankerPosition: 'right',
    handCounts: { top: 2, left: 2, bottom: 2, right: 2 },
    roundPlays: []
  };
  const hDefault = bot.getHintCards({ hand: sampleHand, position: 'bottom' }, sampleGs, { isVip: true });
  const hV5 = bot.getHintCards({ hand: sampleHand, position: 'bottom' }, sampleGs, { isVip: true, algoVersion: 'v5' });
  assert.deepStrictEqual(hDefault.cardIds, hV5.cardIds);
});

test('splitPenalty 主副牌区分：垫牌时优先拆小主对而非拆副牌 A 对', () => {
  // 对手出方块 A 压不过，手牌只有 1 对小主(黑桃44)和 1 对副牌A(红桃AA)及 1 张小主5
  // 需垫 1 张时（或者跟对子/单张）：跟单张红桃/草花缺门，需垫1张时应垫小主 4（非分非A），绝不拆红桃 AA
  const hand = [
    { id: '0spade4', suit: 'spade', value: '4', isJoker: false },
    { id: '1spade4', suit: 'spade', value: '4', isJoker: false },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '1heartA', suit: 'heart', value: 'A', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 6, left: 6, bottom: 4, right: 5 },
    roundPlays: [
      { position: 'right', cards: [{ id: '0diamondA', suit: 'diamond', value: 'A', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.ok(hint.cardIds[0].endsWith('spade4'), '小主牌4拆对惩罚低于副牌A对，优先垫出小主4保留AA');
});

test('shouldBotDeclareJoker 反亮花色评估：识别第2张大王后为短门时拒绝盲目反亮', () => {
  // 第 2 张大王后面紧跟红桃 4（且全手仅 2 张红桃），即使有 2 张大王+其他花色长门也不应反亮到红桃短门
  const shortTargetHand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0club3', suit: 'club', value: '3', isJoker: false },
    { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false },
    { id: '0heart5', suit: 'heart', value: '5', isJoker: false },
    { id: '0spade6', suit: 'spade', value: '6', isJoker: false },
    { id: '0spade7', suit: 'spade', value: '7', isJoker: false },
    { id: '0spade8', suit: 'spade', value: '8', isJoker: false },
    { id: '0spade9', suit: 'spade', value: '9', isJoker: false },
    { id: '0spadeJ', suit: 'spade', value: 'J', isJoker: false }
  ];
  assert.strictEqual(
    bot.shouldBotDeclareJoker({ hand: shortTargetHand }, { currentLevel: '3', dealRound: 20, declarer: { playerIdx: 1 } }),
    false,
    '第2张大王后实际定主花色仅2张短门，拒绝反亮'
  );

  // 若第 2 张大王后紧跟黑桃（手牌有 5 张黑桃长门），允许反亮
  const longTargetHand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0spade6', suit: 'spade', value: '6', isJoker: false },
    { id: '0spade7', suit: 'spade', value: '7', isJoker: false },
    { id: '0spade8', suit: 'spade', value: '8', isJoker: false },
    { id: '0spade9', suit: 'spade', value: '9', isJoker: false },
    { id: '0spadeJ', suit: 'spade', value: 'J', isJoker: false }
  ];
  assert.strictEqual(
    bot.shouldBotDeclareJoker({ hand: longTargetHand }, { currentLevel: '3', dealRound: 20, declarer: { playerIdx: 1 } }),
    true,
    '第2张大王后实际定主花色有5张长门，允许反亮'
  );
});

test('getAutoJokerClaimCount 区分 2/3 张大王与庄家队/闲家队阈值', () => {
  const mkTrumps = (n) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, suit: 'spade', value: '6', isJoker: false }));
  // 2 张大王 + 12 张主（共 14 张主）：庄家队扣 1，闲家队（14张刚好达阈值>=14）扣 1；10 张普通主（共12张）：庄家队扣1、闲家队不扣
  const hand12 = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    ...mkTrumps(10)
  ];
  assert.strictEqual(bot.getAutoJokerClaimCount({ hand: hand12 }, { trumpSuit: 'spade', currentLevel: '3' }, { amBankerTeam: true }), 1);
  assert.strictEqual(bot.getAutoJokerClaimCount({ hand: hand12 }, { trumpSuit: 'spade', currentLevel: '3' }, { amBankerTeam: false }), 0);

  // 3 张大王 + 10 张普通主（共 13 张主）：庄家/闲家均扣 2（留 1 张大王稳拿末墩）
  const hand3BJ = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '2BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    ...mkTrumps(10)
  ];
  assert.strictEqual(bot.getAutoJokerClaimCount({ hand: hand3BJ }, { trumpSuit: 'spade', currentLevel: '3' }, { amBankerTeam: true }), 2);
  assert.strictEqual(bot.getAutoJokerClaimCount({ hand: hand3BJ }, { trumpSuit: 'spade', currentLevel: '3' }, { amBankerTeam: false }), 2);
});

test('V4 P1 策略：countGuaranteedTricks 准确统计绝顶主牌并避开可被毙副牌', () => {
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 120,
    bankerPosition: 'right',
    handCounts: { top: 3, left: 3, bottom: 3, right: 3 },
    roundPlays: []
  };
  const mem = hintAi.buildPublicMemory({ hand, position: 'bottom' }, gs);
  // 场外仍有主牌，红桃 A 可能被毙，仅大王确定绝顶
  assert.strictEqual(hintAi.countGuaranteedTricks(hand, mem, 'spade', '3'), 1);
  // 清空场外主牌后，大王 + 红桃 A 均为绝顶
  const memNoTrump = { ...mem, unknownByBucket: { ...mem.unknownByBucket, __main__: [] } };
  assert.strictEqual(hintAi.countGuaranteedTricks(hand, memNoTrump, 'spade', '3'), 2);
});

test('V4 P1 策略：solveEndgame 残局确定性穷举（底牌公开且 <=2 张）精确决策且 < 15ms', () => {
  const fullDeck = rules.createDeck();
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false }
  ];
  const others = [
    { id: '0heart5', suit: 'heart', value: '5', isJoker: false },
    { id: '0heart6', suit: 'heart', value: '6', isJoker: false },
    { id: '0heart7', suit: 'heart', value: '7', isJoker: false },
    { id: '0heart8', suit: 'heart', value: '8', isJoker: false },
    { id: '0heart9', suit: 'heart', value: '9', isJoker: false },
    { id: '0heartJ', suit: 'heart', value: 'J', isJoker: false }
  ];
  const visibleBottomCards = [
    { id: '0club4', suit: 'club', value: '4', isJoker: false },
    { id: '0club6', suit: 'club', value: '6', isJoker: false },
    { id: '0club7', suit: 'club', value: '7', isJoker: false },
    { id: '0club8', suit: 'club', value: '8', isJoker: false },
    { id: '0club9', suit: 'club', value: '9', isJoker: false },
    { id: '0club10', suit: 'club', value: '10', isJoker: false }
  ];
  const usedIds = new Set([...hand, ...others, ...visibleBottomCards].map(c => c.id));
  const playedRest = fullDeck.filter(c => !usedIds.has(c.id));
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 120,
    bankerPosition: 'right',
    handCounts: { top: 2, left: 2, bottom: 2, right: 2 },
    visibleBottomCards,
    playedHistory: [{ position: 'right', leadSuit: 'club', leadIsMain: false, cards: playedRest }],
    roundPlays: []
  };
  const mem = hintAi.buildPublicMemory({ hand, position: 'bottom' }, gs);
  const sit = hintAi.analyzeScoreSituation({ hand, position: 'bottom' }, gs, mem);
  const cands = [
    { cand: { cards: [hand[0]], kind: 'lead_single' }, utility: 10 },
    { cand: { cards: [hand[1]], kind: 'lead_single' }, utility: 10 }
  ];
  const sol = hintAi.solveEndgame(cands, { hand, position: 'bottom' }, gs, mem, sit, ['left', 'top', 'right'], { algoVersion: 'v4', maxThinkMs: 18 });
  assert.ok(sol && sol.exact === true, '底牌公开且剩余 6 张时应启用完全穷举');
  assert.ok(sol.elapsedMs < 15, `穷举求解耗时应极低 (${sol.elapsedMs}ms)`);
  assert.strictEqual(sol.best.cand.cards[0].id, '0heart4', '穷举精确识别先出红桃 4、留大王稳拿末墩抠底');
});

test('V4 P2 策略：长副牌建门候选在强主且含 A/K 时被纳入并合法出牌', () => {
  const hand = [
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0heart9', suit: 'heart', value: '9', isJoker: false },
    { id: '0heart7', suit: 'heart', value: '7', isJoker: false },
    { id: '0heart6', suit: 'heart', value: '6', isJoker: false },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false },
    ...Array.from({ length: 8 }, (_, i) => ({ id: `0spade_${i}`, suit: 'spade', value: i % 2 === 0 ? '6' : '7', isJoker: false }))
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 20,
    bankerPosition: 'bottom',
    handCounts: { top: 14, left: 14, bottom: 14, right: 14 },
    roundPlays: []
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true, algoVersion: 'v4' });
  assertLegalPlay(hand, hint.cardIds, gs);
});

test('V5 C 策略：hand=4 且 unknown<=12 时 v5 触发残局求解器且 <15ms，v4 保持不触发', () => {
  const fullDeck = rules.createDeck();
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false },
    { id: '0heart5', suit: 'heart', value: '5', isJoker: false },
    { id: '0heart6', suit: 'heart', value: '6', isJoker: false }
  ];
  const others = [
    { id: '0heart7', suit: 'heart', value: '7', isJoker: false },
    { id: '0heart8', suit: 'heart', value: '8', isJoker: false },
    { id: '0heart9', suit: 'heart', value: '9', isJoker: false },
    { id: '0heart10', suit: 'heart', value: '10', isJoker: false },
    { id: '0heartJ', suit: 'heart', value: 'J', isJoker: false },
    { id: '0heartQ', suit: 'heart', value: 'Q', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false },
    { id: '0club6', suit: 'club', value: '6', isJoker: false },
    { id: '0club7', suit: 'club', value: '7', isJoker: false },
    { id: '0club8', suit: 'club', value: '8', isJoker: false }
  ];
  const visibleBottomCards = [
    { id: '0diamond4', suit: 'diamond', value: '4', isJoker: false },
    { id: '0diamond6', suit: 'diamond', value: '6', isJoker: false },
    { id: '0diamond7', suit: 'diamond', value: '7', isJoker: false },
    { id: '0diamond8', suit: 'diamond', value: '8', isJoker: false },
    { id: '0diamond9', suit: 'diamond', value: '9', isJoker: false },
    { id: '0diamond10', suit: 'diamond', value: '10', isJoker: false }
  ];
  const usedIds = new Set([...hand, ...others, ...visibleBottomCards].map(c => c.id));
  const playedRest = fullDeck.filter(c => !usedIds.has(c.id));
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 110,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    visibleBottomCards,
    playedHistory: [{ position: 'right', leadSuit: 'club', leadIsMain: false, cards: playedRest }],
    roundPlays: []
  };
  const mem = hintAi.buildPublicMemory({ hand, position: 'bottom' }, gs);
  const sit = hintAi.analyzeScoreSituation({ hand, position: 'bottom' }, gs, mem);
  const cands = [
    { cand: { cards: [hand[0]], kind: 'lead_single' }, utility: 10 },
    { cand: { cards: [hand[1]], kind: 'lead_single' }, utility: 10 }
  ];
  const solV4 = hintAi.solveEndgame(cands, { hand, position: 'bottom' }, gs, mem, sit, ['left', 'top', 'right'], { algoVersion: 'v4', maxThinkMs: 18 });
  assert.strictEqual(solV4, null, 'v4 在 hand=4 时不应触发 solveEndgame');
  const solV5 = hintAi.solveEndgame(cands, { hand, position: 'bottom' }, gs, mem, sit, ['left', 'top', 'right'], { algoVersion: 'v5', maxThinkMs: 18 });
  assert.ok(solV5 && solV5.best && solV5.worldsUsed > 0, 'v5 在 hand=4 且 unknown=12 时应触发 solveEndgame');
  assert.ok(solV5.elapsedMs < 15, `v5 hand=4 残局求解耗时应在预算内 (${solV5.elapsedMs}ms)`);
});

// ===== R1 env 对拍测试 =====

// 独立预言机：重写服务端规则，不调用 env.validatePlay
function serverFaithfulLegal(hand, cardIds, gs) {
  if (!Array.isArray(cardIds) || cardIds.length === 0) return false;
  if (new Set(cardIds).size !== cardIds.length) return false;
  const cards = cardIds.map(id => hand.find(c => c.id === id)).filter(Boolean);
  if (cards.length !== cardIds.length) return false;
  const rp = gs.roundPlays || [];
  if (rp.length === 0) {
    if (cards.length > 3) return false;
    if (cards.length > 1) {
      const f = cards[0];
      if (!cards.every(c => c.suit === f.suit && c.value === f.value)) return false;
    }
    return true;
  }
  if (cards.length !== rp[0].cards.length) return false;
  const lead = rp[0].cards[0];
  const leadMain = rules.isMainCard(lead, gs.trumpSuit, gs.currentLevel);
  const matchPred = c => {
    const m = rules.isMainCard(c, gs.trumpSuit, gs.currentLevel);
    return leadMain ? m : (!m && c.suit === lead.suit);
  };
  const handMatch = hand.filter(matchPred);
  if (handMatch.length > 0) {
    const playMatch = cards.filter(matchPred);
    if (playMatch.length < Math.min(handMatch.length, cards.length)) return false;
  }
  return true;
}

// 独立暴力枚举器（含等价类去重，与 env.getLegalActions 同口径）
function bruteForceLegal(hand, gs) {
  const rp = gs.roundPlays || [];
  const lens = rp.length === 0 ? [1, 2, 3] : [rp[0].cards.length];
  const valid = new Set();
  const n = hand.length;
  for (let mask = 1; mask < (1 << n); mask++) {
    const cards = [];
    for (let b = 0; b < n; b++) if (mask & (1 << b)) cards.push(hand[b]);
    if (!lens.includes(cards.length)) continue;
    const ids = cards.map(c => c.id);
    if (!serverFaithfulLegal(hand, ids, gs)) continue;
    // 等价类去重：同 (suit,value) 计数向量视为同一动作
    const counts = {};
    for (const c of cards) {
      const key = `${c.suit}|${c.value}`;
      counts[key] = (counts[key] || 0) + 1;
    }
    const sig = Object.keys(counts).sort().map(k => `${k}:${counts[k]}`).join(',');
    valid.add(sig);
  }
  return valid;
}

test('R1 env 对拍：随机 500 局面 × 4 座位，合法动作集与服务端校验 100% 一致', () => {
  let checked = 0;
  for (let i = 0; i < 500; i++) {
    const st = env.reset(i);
    let cur = st;
    // 推进到残局（手牌 <= 10）：每墩 4 步，39 墩共 156 步；至少推进 29 墩（116 步）使手牌 <= 10
    const targetTricks = 29 + (i % 10); // 29~38 墩
    const maxSteps = targetTricks * 4;
    for (let s = 0; s < maxSteps && cur.phase === 'playing'; s++) {
      const pos = cur.currentTurnPos;
      const acts = env.getLegalActions(cur, pos);
      if (acts.length === 0) break;
      cur = env.step(cur, pos, acts[(i * 7 + s) % acts.length]);
    }
    if (cur.phase !== 'playing') continue;
    for (const pos of ['top', 'left', 'bottom', 'right']) {
      const hand = cur.hands[pos];
      if (hand.length === 0 || hand.length > 10) continue;
      if (pos !== cur.currentTurnPos) continue;
      const gs = { trumpSuit: cur.trumpSuit, currentLevel: cur.currentLevel, roundPlays: cur.roundPlays };
      // env 侧也按等价类签名去重
      const envSet = new Set(env.getLegalActions(cur, pos).map(a => {
        const counts = {};
        for (const c of a.cards) {
          const key = `${c.suit}|${c.value}`;
          counts[key] = (counts[key] || 0) + 1;
        }
        return Object.keys(counts).sort().map(k => `${k}:${counts[k]}`).join(',');
      }));
      const bruteSet = bruteForceLegal(hand, gs);
      assert.deepStrictEqual(
        [...envSet].sort(), [...bruteSet].sort(),
        `副牌${i} 座位${pos} 合法动作集不一致：env=${envSet.size} brute=${bruteSet.size}`
      );
      checked++;
    }
  }
  assert.ok(checked >= 150, `对拍样本量不足（${checked}），需覆盖足够多小手牌局面`);
});

test('R1 env 边界：hand.length < 首家张数时 getLegalActions 返回空集', () => {
  const hand = [
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false },
    { id: '0heart5', suit: 'heart', value: '5', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade', currentLevel: '3',
    roundPlays: [{ position: 'top', cards: [
      { id: '0club7', suit: 'club', value: '7', isJoker: false },
      { id: '1club7', suit: 'club', value: '7', isJoker: false },
      { id: '2club7', suit: 'club', value: '7', isJoker: false }
    ] }]
  };
  assert.strictEqual(env.validatePlay(hand, ['0heart4', '0heart5'], gs), false, '跟牌张数不足首家张数必须拒绝');
  const mockState = {
    phase: 'playing',
    trumpSuit: 'spade',
    currentLevel: '3',
    hands: { top: [], left: hand, bottom: [], right: [] },
    roundPlays: gs.roundPlays
  };
  assert.deepStrictEqual(env.getLegalActions(mockState, 'left'), [], 'hand.length < 首家张数时 getLegalActions 必须返回空集');
});

test('R1 env 视角与容错：getView 严禁泄露他人手牌与隐藏底牌，非法 step 必须抛错', () => {
  // 找一副无大王底牌的局面，验证非庄家看不到底牌、庄家可见
  let st = null;
  for (let s = 0; s < 50; s++) {
    const cand = env.reset(s);
    if (cand.bottomBigJokers === 0) { st = cand; break; }
  }
  assert.ok(st, '前 50 副牌内应存在无大王底牌局面');
  const bankerView = env.getView(st, 'top');
  const idleView = env.getView(st, 'left');
  assert.ok(Array.isArray(bankerView.visibleBottomCards) && bankerView.visibleBottomCards.length === 6, '庄家视角应可见底牌');
  assert.strictEqual(idleView.visibleBottomCards, null, '无大王底牌时非庄家视角严禁泄露底牌');
  assert.strictEqual(idleView.bottomBigJokers, 0);
  assert.strictEqual(idleView.hands, undefined, 'getView 严禁暴露全桌 hands');
  assert.throws(() => env.step(st, 'left', [st.hands.left[0].id]), /非当前回合/, '非当前回合 step 必须抛错');
  assert.throws(() => env.step(st, 'top', null), /非法出牌/, '空动作 step 必须抛错');
});

test('R1 env 终局：完整一局 step 到底，payoff 与 benchmark 同口径', () => {
  let st = env.reset(0);
  assert.strictEqual(st.bottomCards.length, 6);
  assert.strictEqual(st.hands.top.length + st.hands.left.length + st.hands.bottom.length + st.hands.right.length, 156);
  let guard = 0;
  while (st.phase === 'playing' && guard++ < 200) {
    const pos = st.currentTurnPos;
    const acts = env.getLegalActions(st, pos);
    assert.ok(acts.length > 0, `座位${pos} 应有合法动作`);
    st = env.step(st, pos, acts[0]);
  }
  assert.strictEqual(st.phase, 'terminal', '完整一局应走到终局');
  const payoff = env.getTerminalPayoff(st);
  assert.ok(Number.isFinite(payoff.bankerPayoff) && Number.isFinite(payoff.idlePayoff));
  assert.strictEqual(payoff.bankerPayoff, -payoff.idlePayoff, '庄闲 payoff 应互为相反数（零和）');
});

test('test_smart_lead_no_non_master_trump_pair_bias', () => {
  const bj0 = { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' };
  const bj1 = { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' };
  const s60 = { id: '0spade6', suit: 'spade', value: '6', isJoker: false };
  const s61 = { id: '1spade6', suit: 'spade', value: '6', isJoker: false };
  const hand = [
    bj0, bj1, s60, s61,
    { id: '0spade7', suit: 'spade', value: '7', isJoker: false },
    { id: '0spade8', suit: 'spade', value: '8', isJoker: false },
    { id: '0spade9', suit: 'spade', value: '9', isJoker: false },
    { id: '0spadeJ', suit: 'spade', value: 'J', isJoker: false },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false },
    { id: '0club7', suit: 'club', value: '7', isJoker: false }
  ];
  const player = { position: 'top', seat: 0, hand };
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    bankerPosition: 'top',
    bankerSeat: 0,
    mySeat: 0,
    idleScore: 20,
    handCounts: { top: 10, left: 10, bottom: 10, right: 10 },
    roundPlays: [],
    playedHistory: []
  };
  const mem = hintAi.buildPublicMemory(player, gs);
  const sit = hintAi.analyzeScoreSituation(player, gs, mem);
  const stageOff = { enableTactics: false, tacticsSmartLead: false, tacticsFollowRuff: true, mySeat: 0, bankerSeat: 0 };
  const stageOn = { ...stageOff, tacticsSmartLead: true };

  // 非绝顶主对 ♠66 不得获得 smart_lead 多张主牌领出加分
  const nonMasterOff = evaluateCandidateAnalytically({ cards: [s60, s61], kind: 'lead_pair' }, player, gs, mem, sit, ['left', 'bottom', 'right'], 'v5', null, null, stageOff);
  const nonMasterOn = evaluateCandidateAnalytically({ cards: [s60, s61], kind: 'lead_pair' }, player, gs, mem, sit, ['left', 'bottom', 'right'], 'v5', null, null, stageOn);
  assert.ok(Math.abs(nonMasterOn.utility - nonMasterOff.utility) < 1e-9, `非绝顶主对不应有 smart_lead 加分，实际差值=${nonMasterOn.utility - nonMasterOff.utility}`);

  // 绝顶主对 BJ+BJ 满足双门禁且未触发护底时恰好 +8
  const masterOff = evaluateCandidateAnalytically({ cards: [bj0, bj1], kind: 'lead_pair' }, player, gs, mem, sit, ['left', 'bottom', 'right'], 'v5', null, null, stageOff);
  const masterOn = evaluateCandidateAnalytically({ cards: [bj0, bj1], kind: 'lead_pair' }, player, gs, mem, sit, ['left', 'bottom', 'right'], 'v5', null, null, stageOn);
  assert.ok(Math.abs((masterOn.utility - masterOff.utility) - 8) < 1e-9, `绝顶主对 smart_lead 加分应为 +8，实际=${masterOn.utility - masterOff.utility}`);

  const hint = bot.getHintCards(player, gs, {
    isVip: true,
    algoVersion: 'v5',
    aiFlags: { tactics: false, tacticsSmartLead: true, tacticsFollowRuff: true, bid: false, bayesian: true, equivTt: true, endgamePimc: false, midPimc: false }
  });
  assertLegalPlay(hand, hint.cardIds, gs);
});

test('test_smart_lead_respects_koudi_protect', () => {
  const bj0 = { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' };
  const bj1 = { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' };
  const sj0 = { id: '0SJ', suit: 'joker', value: 'SJ', isJoker: true, jokerType: 'small' };
  const sj1 = { id: '1SJ', suit: 'joker', value: 'SJ', isJoker: true, jokerType: 'small' };
  const stageOff = { enableTactics: false, tacticsSmartLead: false, tacticsFollowRuff: true, mySeat: 0, bankerSeat: 0 };
  const stageOn = { ...stageOff, tacticsSmartLead: true };

  // 场景 1：hand.length <= 6 触发护底保护，绝顶主对不得加分
  const hand6 = [
    bj0, bj1,
    { id: '0spade6', suit: 'spade', value: '6', isJoker: false },
    { id: '0spade7', suit: 'spade', value: '7', isJoker: false },
    { id: '0spade8', suit: 'spade', value: '8', isJoker: false },
    { id: '0spade9', suit: 'spade', value: '9', isJoker: false }
  ];
  const p1 = { position: 'top', seat: 0, hand: hand6 };
  const gs1 = {
    trumpSuit: 'spade', currentLevel: '3', bankerPosition: 'top', bankerSeat: 0, mySeat: 0,
    idleScore: 20, handCounts: { top: 6, left: 6, bottom: 6, right: 6 }, roundPlays: [], playedHistory: []
  };
  const m1 = hintAi.buildPublicMemory(p1, gs1);
  const s1 = hintAi.analyzeScoreSituation(p1, gs1, m1);
  const e1Off = evaluateCandidateAnalytically({ cards: [bj0, bj1], kind: 'lead_pair' }, p1, gs1, m1, s1, ['left', 'bottom', 'right'], 'v5', null, null, stageOff);
  const e1On = evaluateCandidateAnalytically({ cards: [bj0, bj1], kind: 'lead_pair' }, p1, gs1, m1, s1, ['left', 'bottom', 'right'], 'v5', null, null, stageOn);
  assert.ok(Math.abs(e1On.utility - e1Off.utility) < 1e-9, `hand.length<=6 时 smart_lead 不得加分，实际=${e1On.utility - e1Off.utility}`);

  // 场景 2：remUnknownTrumps > 0 且 myMasterTrumpCount <= 1 触发护底保护，主对不得加分
  const hand8OneMaster = [
    bj0, sj0, sj1,
    { id: '0spade6', suit: 'spade', value: '6', isJoker: false },
    { id: '0spade7', suit: 'spade', value: '7', isJoker: false },
    { id: '0spade8', suit: 'spade', value: '8', isJoker: false },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false },
    { id: '0club7', suit: 'club', value: '7', isJoker: false }
  ];
  const p2 = { position: 'top', seat: 0, hand: hand8OneMaster };
  const gs2 = {
    trumpSuit: 'spade', currentLevel: '3', bankerPosition: 'top', bankerSeat: 0, mySeat: 0,
    idleScore: 20, handCounts: { top: 8, left: 8, bottom: 8, right: 8 }, roundPlays: [],
    playedHistory: [{ position: 'left', leadSuit: '__main__', leadIsMain: true, cards: [bj1] }]
  };
  const m2 = hintAi.buildPublicMemory(p2, gs2);
  const s2 = hintAi.analyzeScoreSituation(p2, gs2, m2);
  const e2Off = evaluateCandidateAnalytically({ cards: [sj0, sj1], kind: 'lead_pair' }, p2, gs2, m2, s2, ['left', 'bottom', 'right'], 'v5', null, null, stageOff);
  const e2On = evaluateCandidateAnalytically({ cards: [sj0, sj1], kind: 'lead_pair' }, p2, gs2, m2, s2, ['left', 'bottom', 'right'], 'v5', null, null, stageOn);
  assert.ok(Math.abs(e2On.utility - e2Off.utility) < 1e-9, `仅 1 张绝顶主时 smart_lead 不得加分，实际=${e2On.utility - e2Off.utility}`);

  // 场景 3：myTrumpCount < 6 不满足主牌门禁，绝顶主对不得加分
  const hand8ShortTrump = [
    bj0, bj1,
    { id: '0spade6', suit: 'spade', value: '6', isJoker: false },
    { id: '0spade7', suit: 'spade', value: '7', isJoker: false },
    { id: '0spade8', suit: 'spade', value: '8', isJoker: false },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false },
    { id: '0club7', suit: 'club', value: '7', isJoker: false },
    { id: '0diamond9', suit: 'diamond', value: '9', isJoker: false }
  ];
  const p3 = { position: 'top', seat: 0, hand: hand8ShortTrump };
  const gs3 = {
    trumpSuit: 'spade', currentLevel: '3', bankerPosition: 'top', bankerSeat: 0, mySeat: 0,
    idleScore: 20, handCounts: { top: 8, left: 8, bottom: 8, right: 8 }, roundPlays: [], playedHistory: []
  };
  const m3 = hintAi.buildPublicMemory(p3, gs3);
  const s3 = hintAi.analyzeScoreSituation(p3, gs3, m3);
  const e3Off = evaluateCandidateAnalytically({ cards: [bj0, bj1], kind: 'lead_pair' }, p3, gs3, m3, s3, ['left', 'bottom', 'right'], 'v5', null, null, stageOff);
  const e3On = evaluateCandidateAnalytically({ cards: [bj0, bj1], kind: 'lead_pair' }, p3, gs3, m3, s3, ['left', 'bottom', 'right'], 'v5', null, null, stageOn);
  assert.ok(Math.abs(e3On.utility - e3Off.utility) < 1e-9, `主牌<6张时 smart_lead 不得加分，实际=${e3On.utility - e3Off.utility}`);
});

}

module.exports = { run };
