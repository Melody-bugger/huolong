/**
 * 攉龙核心规则单元测试（拆分自 test-huolong-rules.js）
 */
const assert = require('assert');
const rules = require('../../games/huolong/rules');
const bot = require('../../games/huolong/bot');

function runRulesTests(test) {
  test('3 副牌总计 162 张且总分 300 分', () => {
    const deck = rules.createDeck();
    assert.strictEqual(deck.length, 162);
    const totalScore = deck.reduce((sum, c) => sum + c.score, 0);
    assert.strictEqual(totalScore, 300);
    const bigJokers = deck.filter(c => c.jokerType === 'big').length;
    const smallJokers = deck.filter(c => c.jokerType === 'small').length;
    assert.strictEqual(bigJokers, 3);
    assert.strictEqual(smallJokers, 3);
  });

  test('升级逻辑 advanceLevel 与过 A 判定', () => {
    assert.strictEqual(rules.advanceLevel('3', 0), '3');
    assert.strictEqual(rules.advanceLevel('3', 2), '5');
    assert.strictEqual(rules.advanceLevel('K', 5), 'A');
    assert.strictEqual(rules.passedA('K'), false);
    assert.strictEqual(rules.passedA('A'), true);
  });

  test('物理座位分队与轮转顺序', () => {
    const room = {
      players: [
        { position: 'right', name: 'R' },
        { position: 'top', name: 'T' },
        { position: 'left', name: 'L' },
        { position: 'bottom', name: 'B' }
      ]
    };
    assert.strictEqual(rules.getPartnerIndex(room, 0), 2);
    assert.strictEqual(rules.getPartnerIndex(room, 1), 3);
    assert.strictEqual(rules.getTeamOfPlayer(room, 1), rules.getTeamOfPlayer(room, 3));
    assert.notStrictEqual(rules.getTeamOfPlayer(room, 0), rules.getTeamOfPlayer(room, 1));
    assert.strictEqual(rules.getNextPlayerBySeat(room, 1), 2);
    assert.strictEqual(rules.getNextPlayerBySeat(room, 2), 3);
    assert.strictEqual(rules.getNextPlayerBySeat(room, 3), 0);
    assert.strictEqual(rules.getNextPlayerBySeat(room, 0), 1);
  });

  test('主牌判定与牌力大小排序', () => {
    const trump = 'spade';
    const level = '5';
    const bj = { suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' };
    const sj = { suit: 'joker', value: 'SJ', isJoker: true, jokerType: 'small' };
    const mainLvl = { suit: 'spade', value: '5', isJoker: false };
    const subLvl = { suit: 'heart', value: '5', isJoker: false };
    const main2 = { suit: 'spade', value: '2', isJoker: false };
    const sub2 = { suit: 'club', value: '2', isJoker: false };
    const trumpA = { suit: 'spade', value: 'A', isJoker: false };
    const offA = { suit: 'heart', value: 'A', isJoker: false };

    [bj, sj, mainLvl, subLvl, main2, sub2, trumpA].forEach(c => {
      assert.strictEqual(rules.isMainCard(c, trump, level), true);
    });
    assert.strictEqual(rules.isMainCard(offA, trump, level), false);

    const ordered = [bj, sj, mainLvl, subLvl, main2, sub2, trumpA, offA]
      .map(c => rules.getCardPower(c, trump, level));
    for (let i = 0; i < ordered.length - 1; i++) {
      assert.ok(ordered[i] > ordered[i + 1], `power[${i}]=${ordered[i]} should > power[${i + 1}]=${ordered[i + 1]}`);
    }
  });

  test('牌型等级判定：单张/对子/三张/混杂', () => {
    const c1 = { suit: 'heart', value: '8' };
    const c2 = { suit: 'heart', value: '8' };
    const c3 = { suit: 'heart', value: '8' };
    const diff = { suit: 'club', value: '8' };
    assert.strictEqual(rules.getPlayType([c1]), 1);
    assert.strictEqual(rules.getPlayType([c1, c2]), 2);
    assert.strictEqual(rules.getPlayType([c1, diff]), 0);
    assert.strictEqual(rules.getPlayType([c1, c2, c3]), 3);
    assert.strictEqual(rules.getPlayType([c1, c2, diff]), 0);
  });

  test('扣王与底牌补牌逻辑', () => {
    const player = {
      hand: [
        { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
        { id: '0heart3', suit: 'heart', value: '3', isJoker: false },
        { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }
      ]
    };
    assert.strictEqual(rules.countBigJokersInHand(player), 2);
    const taken = rules.takeBigJokersFromHand(player, 1);
    assert.strictEqual(taken.length, 1);
    assert.strictEqual(rules.countBigJokersInHand(player), 1);

    const bottom = [
      { id: 'b1', suit: 'club', value: '5', isJoker: false },
      { id: 'b2', suit: 'club', value: '4', isJoker: false },
      { id: 'b3', suit: 'club', value: '9', isJoker: false }
    ];
    const res = rules.pickCardsFromBottomForJokerClaim(bottom, 1, 'spade', '3');
    assert.strictEqual(res.taken.length, 1);
    assert.strictEqual(res.taken[0].id, 'b2');
    assert.strictEqual(res.remaining.length, 2);
  });

  test('机器人自动扣底优先扣非主非分小牌', () => {
    const hand = [
      { id: 'bj', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
      { id: 'h5', suit: 'heart', value: '5', isJoker: false },
      { id: 'h10', suit: 'heart', value: '10', isJoker: false },
      { id: 'c3', suit: 'club', value: '3', isJoker: false },
      { id: 'c4', suit: 'club', value: '4', isJoker: false },
      { id: 'c6', suit: 'club', value: '6', isJoker: false },
      { id: 'c7', suit: 'club', value: '7', isJoker: false },
      { id: 'c8', suit: 'club', value: '8', isJoker: false },
      { id: 'c9', suit: 'club', value: '9', isJoker: false }
    ];
    const buried = bot.getAutoBuryCards({ hand }, { trumpSuit: 'spade', currentLevel: 'A' });
    assert.strictEqual(buried.length, 6);
    assert.ok(!buried.includes('bj'), '不应扣大王');
    assert.ok(!buried.includes('h5') && !buried.includes('h10'), '不应优先扣分牌');
  });

  test('机器人跟牌优先出同花色非分小牌', () => {
    const hand = [
      { id: 'h4', suit: 'heart', value: '4', isJoker: false },
      { id: 'h5', suit: 'heart', value: '5', isJoker: false },
      { id: 'c3', suit: 'club', value: '3', isJoker: false }
    ];
    const play = bot.getAutoPlayCards({ hand }, {
      trumpSuit: 'spade',
      currentLevel: 'A',
      roundPlays: [{ cards: [{ id: 'lead', suit: 'heart', value: '9', isJoker: false }] }]
    });
    assert.deepStrictEqual(play, ['h4']);
  });

  test('加权发牌从牌堆准确抽走 1 张', () => {
    const deck = rules.createDeck();
    const picked = rules.drawWeightedCardFromDeck(deck, 5, 'spade', '3');
    assert.ok(picked && picked.id);
    assert.strictEqual(deck.length, 161);
  });
}

module.exports = { runRulesTests };
