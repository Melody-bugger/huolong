'use strict';
const assert = require('assert');
const rules = require('../../../games/huolong/rules');
const fk = require('../../../games/huolong/ai/fast-kernel');
const { fastFollowPlay } = require('../../../games/huolong/ai/follow-strategy');
const { removeCardsFromHand } = require('../../../games/huolong/ai/card-utils');
const sim = require('../../benchmark-sim');

function run(test) {
  test('Stage113 forced physical single: trump, no-trump and off-suit level', () => {
    const deck = rules.createDeck();
    const card = (suit, value) => deck.find(c => c.suit === suit && c.value === value);
    for (const [ts, lead, match, other] of [
      ['spade', card('spade', '6'), card('spade', '4'), card('club', '5')],
      [null, card('club', '7'), card('club', '8'), card('heart', '9')],
      ['spade', card('heart', '3'), card('diamond', '3'), card('club', '7')]
    ]) {
      const hand = [other, match], roundPlays = [{ position: 'top', cards: [lead] }];
      const before = JSON.stringify({ hand, roundPlays });
      for (const enhanced of [false, true]) {
        const result = fastFollowPlay(hand, roundPlays, 'left', ts, '3', true, { enhanced });
        assert.deepStrictEqual(result.map(c => c.id), [match.id]);
        assert.strictEqual(result[0], match);
        assert.strictEqual(rules.validatePlay(hand, [match.id], { trumpSuit: ts, currentLevel: '3', roundPlays }).ok, true);
      }
      assert.strictEqual(JSON.stringify({ hand, roundPlays }), before);
    }
  });
  test('Stage113 integer encodings preserve separate physical signatures, removal order and reentry', () => {
    const copies = rules.createDeck().filter(c => c.suit === 'club' && c.value === '7');
    assert.strictEqual(fk.cardsToMoveCode([copies[0]]), fk.cardsToMoveCode([copies[1]]));
    assert.notStrictEqual(JSON.stringify([copies[0].id].sort()), JSON.stringify([copies[1].id].sort()));
    const hand = [...copies], snapshot = hand.slice();
    assert.deepStrictEqual(removeCardsFromHand(hand, [copies[1]]), [copies[0], copies[2]]);
    assert.deepStrictEqual(hand, snapshot);
    let nested;
    const reentrant = { get id() { nested = removeCardsFromHand(copies, [copies[2]]); return copies[1].id; } };
    assert.deepStrictEqual(removeCardsFromHand([copies[0], reentrant], [copies[0]]), [reentrant]);
    assert.deepStrictEqual(nested, [copies[0], copies[1]]);
    const lead = rules.createDeck().find(c => c.suit === 'club' && c.value === '4');
    const chosen = fastFollowPlay(copies, [{ position: 'top', cards: [lead] }], 'left', 'spade', '3');
    assert.strictEqual(chosen[0].id, copies[0].id);
  });
  test('Stage113 ten complete self-play games repeated: every physical step legal, deterministic and private', () => {
    const originalNow = Date.now;
    Date.now = () => 0;
    try {
      const play = () => {
        const trace = [];
        for (let game = 0; game < 10; game++) {
          const deal = sim.generateDuplexDeal(game, 1133001), state = sim.createDealState(deal);
          const flags = sim.buildProductionEvalFlags();
          let steps = 0;
          while (state.hands[sim.SEAT_TURN_ORDER[state.leaderIdx]].length || state.off) {
            const seat = (state.leaderIdx + state.off) % 4, pos = sim.SEAT_TURN_ORDER[seat];
            const gs = sim.buildAlignedDecisionGs(deal, state, pos, seat, flags);
            gs.players = new Proxy({}, { get() { throw new Error('hidden players'); } });
            gs.hands = new Proxy({}, { get() { throw new Error('hidden hands'); } });
            if (seat !== 0) Object.defineProperty(gs, 'bottomCards', { get() { throw new Error('hidden bottom'); } });
            const hand = state.hands[pos], before = JSON.stringify(hand);
            const res = sim.callAlgoHint('v5', { position: pos, seat, hand }, gs, { worldCount: 1, maxThinkMs: 500 });
            assert.strictEqual(JSON.stringify(hand), before);
            assert.strictEqual(rules.validatePlay(hand, res.cardIds, gs).ok, true);
            const cards = sim.selectPlayedCards(hand, res);
            assert.strictEqual(cards.length, res.cardIds.length);
            trace.push({ game, trick: state.trick, seat, ids: res.cardIds.slice().sort(), observable: JSON.stringify(res) });
            sim.applyDuplexPlay(deal, state, seat, pos, cards);
            assert.ok(++steps <= 156);
          }
          assert.ok(Object.values(state.hands).every(hand => hand.length === 0));
        }
        return trace;
      };
      const first = play(), second = play();
      assert.ok(first.length >= 520);
      assert.deepStrictEqual(second, first);
    } finally { Date.now = originalNow; }
  });
}
module.exports = { run };
