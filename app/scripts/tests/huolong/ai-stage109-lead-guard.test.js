/** Stage 109 Wave 2: AI lead hard guard, multi-card follow regression tests & step-by-step self-play legality smoke. */
'use strict';
const assert = require('assert');
const rules = require('../../../games/huolong/rules');
const env = require('../../../games/huolong/env');
const { DEFAULT_AI_FLAGS } = require('../../../games/huolong/ai/card-utils');
const { generateCandidates } = require('../../../games/huolong/ai/lead-strategy');
const { fastLeadPlay } = require('../../../games/huolong/ai/follow-strategy');
const { computeVipHint } = require('../../../games/huolong/hint-ai');
const bot = require('../../../games/huolong/bot');

let seq = 1;
function mk(suit, value, jokerType = null) {
  return {
    id: `s109_${seq++}_${suit || jokerType}_${value}`,
    suit,
    value,
    jokerType,
    isJoker: !!jokerType,
    score: jokerType ? 0 : rules.getCardScore(value)
  };
}

function run(test) {
  test('Stage 109 keeps Stage 108 DEFAULT_AI_FLAGS untouched', () => {
    assert.strictEqual(DEFAULT_AI_FLAGS.tacticsMultiFollowFix, true);
    assert.strictEqual(DEFAULT_AI_FLAGS.tacticsLeadThrow, false);
  });

  test('Stage 109 AI lead hard guard forbids tractor and throw even with tacticsLeadThrow:true', () => {
    const hand = [
      mk('heart', 'K'), mk('heart', 'K'),
      mk('heart', 'A'), mk('heart', 'A'),
      mk('heart', 'Q'), mk('heart', '9'),
      mk('club', '6'), mk('diamond', '7')
    ];
    const player = { position: 'top', seat: 0, hand };
    const gs = {
      trumpSuit: 'spade',
      currentLevel: '3',
      bankerPosition: 'top',
      idleScore: 10,
      roundPlays: [],
      playedHistory: [],
      aiFlags: { ...DEFAULT_AI_FLAGS, tacticsLeadThrow: true }
    };
    const cands = generateCandidates(player, gs, { unknownByBucket: { __main__: [], spade: [], heart: [], diamond: [], club: [] } }, 'v5');
    assert.ok(cands.length > 0);
    for (const c of cands) {
      assert.ok(c.cards.length >= 1 && c.cards.length <= 3, `lead cand length=${c.cards.length}`);
      assert.strictEqual(rules.validateLead(c.cards).ok, true, `invalid lead cand: ${rules.classifyPlay(c.cards)}`);
    }

    const vipRes = computeVipHint(player, gs, { worldCount: 2, maxThinkMs: 8, tacticsLeadThrow: true });
    const vipCards = vipRes.cardIds.map(id => hand.find(c => c.id === id));
    assert.ok(rules.validateLead(vipCards).ok, 'computeVipHint lead must pass validateLead');
    assert.ok(vipCards.length <= 3);

    const botVip = bot.getHintCards(player, gs, { isVip: true, worldCount: 2, maxThinkMs: 8, tacticsLeadThrow: true });
    const botVipCards = botVip.cardIds.map(id => hand.find(c => c.id === id));
    assert.ok(rules.validateLead(botVipCards).ok, 'bot.getHintCards(vip) lead must pass validateLead');

    const botBasic = bot.getHintCards(player, gs, { isVip: false });
    const botBasicCards = botBasic.cardIds.map(id => hand.find(c => c.id === id));
    assert.ok(rules.validateLead(botBasicCards).ok, 'bot.getHintCards(basic) lead must pass validateLead');

    const flPlay = fastLeadPlay(hand, 'spade', '3', 'top', { enhanced: true });
    assert.ok(rules.validateLead(flPlay).ok, 'fastLeadPlay must pass validateLead');
  });

  test('Stage 109 multi-card follow regression: same-suit singles without pair/triple remain legal', () => {
    const emptyMem = { unknownByBucket: { __main__: [], spade: [], heart: [], diamond: [], club: [] } };
    // Pair lead ♦A♦A, hand has 3 diamonds without pair
    const pairHand = [mk('club', '7'), mk('diamond', 'K'), mk('diamond', '10'), mk('diamond', '4'), mk('spade', '5'), mk('heart', '6')];
    const pairGs = {
      trumpSuit: 'spade',
      currentLevel: '3',
      bankerPosition: 'top',
      idleScore: 0,
      roundPlays: [{ seat: 0, position: 'top', cards: [mk('diamond', 'A'), mk('diamond', 'A')] }],
      playedHistory: [],
      aiFlags: { ...DEFAULT_AI_FLAGS }
    };
    const pairPlayer = { position: 'left', seat: 1, hand: pairHand };
    const pairCands = generateCandidates(pairPlayer, pairGs, emptyMem, 'v5');
    assert.ok(pairCands.length > 0, 'pair follow with sufficient diamond singles must produce candidates');
    const pairHint = computeVipHint(pairPlayer, pairGs, { worldCount: 2, maxThinkMs: 8 });
    assert.strictEqual(pairHint.cardIds.length, 2, 'must follow 2 cards on pair lead');
    const pairVal = rules.validatePlay(pairHand, pairHint.cardIds, pairGs);
    assert.strictEqual(pairVal.ok, true, `pair follow must pass validatePlay: ${pairVal.error}`);
    for (const id of pairHint.cardIds) {
      assert.strictEqual(pairHand.find(c => c.id === id).suit, 'diamond', 'must follow diamond suit');
    }

    // Triple lead ♣A♣A♣A, hand has 3 clubs without triple
    const tripleHand = [mk('heart', '7'), mk('club', 'K'), mk('club', '10'), mk('club', '4'), mk('spade', '5'), mk('diamond', '6')];
    const tripleGs = {
      trumpSuit: 'spade',
      currentLevel: '3',
      bankerPosition: 'top',
      idleScore: 0,
      roundPlays: [{ seat: 0, position: 'top', cards: [mk('club', 'A'), mk('club', 'A'), mk('club', 'A')] }],
      playedHistory: [],
      aiFlags: { ...DEFAULT_AI_FLAGS }
    };
    const triplePlayer = { position: 'left', seat: 1, hand: tripleHand };
    const tripleCands = generateCandidates(triplePlayer, tripleGs, emptyMem, 'v5');
    assert.ok(tripleCands.length > 0, 'triple follow with sufficient club singles must produce candidates');
    const tripleHint = computeVipHint(triplePlayer, tripleGs, { worldCount: 2, maxThinkMs: 8 });
    assert.strictEqual(tripleHint.cardIds.length, 3, 'must follow 3 cards on triple lead');
    const tripleVal = rules.validatePlay(tripleHand, tripleHint.cardIds, tripleGs);
    assert.strictEqual(tripleVal.ok, true, `triple follow must pass validatePlay: ${tripleVal.error}`);
    for (const id of tripleHint.cardIds) {
      assert.strictEqual(tripleHand.find(c => c.id === id).suit, 'club', 'must follow club suit');
    }
  });

  test('Stage 109 step-by-step full-game AI self-play legality smoke (>= 100 steps)', () => {
    let cur = env.reset(20261224);
    let totalSteps = 0;
    let leadChecks = 0;
    let multiFollowChecks = 0;
    let sloughChecks = 0;
    while (cur.phase === 'playing' && totalSteps < 160) {
      const pos = cur.currentTurnPos;
      const seat = rules.seatNoFromPosition(pos);
      const hand = cur.hands[pos];
      const gs = {
        trumpSuit: cur.trumpSuit,
        currentLevel: cur.currentLevel,
        bankerPosition: cur.bankerPosition,
        idleScore: cur.idleScore,
        roundPlays: cur.roundPlays,
        playedHistory: cur.playedHistory,
        aiFlags: { ...DEFAULT_AI_FLAGS }
      };
      const isLead = cur.roundPlays.length === 0;
      const hint = computeVipHint({ position: pos, seat, hand }, gs, { worldCount: 2, maxThinkMs: 8 });
      const cards = hint.cardIds.map(id => hand.find(c => c.id === id)).filter(Boolean);
      assert.strictEqual(cards.length, hint.cardIds.length, `step#${totalSteps} returned card not in hand`);
      const vPlay = env.validatePlay(hand, hint.cardIds, gs);
      assert.strictEqual(vPlay, true, `step#${totalSteps} (lead=${isLead}) invalid play via env.validatePlay`);
      const vRule = rules.validatePlay(hand, hint.cardIds, gs);
      assert.strictEqual(vRule.ok, true, `step#${totalSteps} (lead=${isLead}) invalid play via rules.validatePlay: ${vRule.error}`);
      if (isLead) {
        const vLead = rules.validateLead(cards);
        assert.strictEqual(vLead.ok, true, `step#${totalSteps} lead failed validateLead: ${vLead.error}`);
        assert.ok(['single', 'pair', 'triple'].includes(rules.classifyPlay(cards)));
        assert.ok(cards.length >= 1 && cards.length <= 3);
        leadChecks++;
      } else {
        const leadCards = cur.roundPlays[0].cards;
        if (leadCards.length >= 2) multiFollowChecks++;
        const leadBucket = rules.isMainCard(leadCards[0], cur.trumpSuit, cur.currentLevel) ? '__main__' : leadCards[0].suit;
        const bucketOf = (c) => rules.isMainCard(c, cur.trumpSuit, cur.currentLevel) ? '__main__' : c.suit;
        if (cards.some(c => bucketOf(c) !== leadBucket)) sloughChecks++;
      }
      cur = env.step(cur, pos, hint.cardIds);
      totalSteps++;
    }
    assert.ok(totalSteps >= 100, `expected >=100 steps, got ${totalSteps}`);
    assert.ok(leadChecks >= 25, `expected >=25 lead tricks, got ${leadChecks}`);
    assert.ok(multiFollowChecks >= 1, 'expected at least 1 multi-card follow step');
    assert.ok(sloughChecks >= 1, 'expected at least 1 off-suit slough step');
  });
}

module.exports = { run };
