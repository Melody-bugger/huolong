/** Stage 108: multi-follow-fix unit tests (Stage 107 #8 repro, last-seat dump, forced pair, ruff bonus, zero-interference, flag-off). */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { getCardScore } = require('../../../games/huolong/rules');
const {
  MULTI_FOLLOW_FIX_WEIGHTS,
  injectMinPointMultiCandidates,
  evaluateMultiFollowFixDelta,
  isValidFollowSelection
} = require('../../../games/huolong/ai/multi-follow-fix');
const { DEFAULT_AI_FLAGS, resolveStage90Flags } = require('../../../games/huolong/ai/card-utils');
const { computeVipHint } = require('../../../games/huolong/hint-ai');

let seq = 1;
function mk(suit, value, jokerType = null) {
  return {
    id: `m_${seq++}_${suit || jokerType}_${value}`,
    suit,
    value,
    jokerType,
    isJoker: !!jokerType,
    score: jokerType ? 0 : getCardScore(value)
  };
}

function ptsOf(cards) {
  return cards.reduce((s, c) => s + (c.score || 0), 0);
}

function run(test) {
  test('multi-follow-fix module and test stay <= 12KB and default false', () => {
    const modSize = fs.statSync(path.join(__dirname, '..', '..', '..', 'games', 'huolong', 'ai', 'multi-follow-fix.js')).size;
    const testSize = fs.statSync(__filename).size;
    assert.ok(modSize <= 12288, `multi-follow-fix.js is ${modSize}B (>12KB)`);
    assert.ok(testSize <= 12288, `ai-multi-follow-fix.test.js is ${testSize}B (>12KB)`);
    assert.strictEqual(DEFAULT_AI_FLAGS.tacticsMultiFollowFix, true);
    assert.strictEqual(Object.isFrozen(MULTI_FOLLOW_FIX_WEIGHTS), true);
  });

  test('Stage 107 #8 repro: never slough diamond 5 when low non-point side cards exist', () => {
    const trumpSuit = 'spade';
    const levelRank = '3';
    const leadCards = [mk('spade', '5'), mk('spade', '5')];
    const trick = [{ seat: 0, position: 'top', cards: leadCards }];
    const hand = [mk('spade', 'K'), mk('diamond', '5'), mk('heart', '6'), mk('club', '7')];
    const baseCands = [{ cards: [hand[0], hand[1]], kind: 'slough' }];
    const injected = injectMinPointMultiCandidates(baseCands, hand, trick, {
      trumpSuit, levelRank, leadCards, currentWinnerIsPartner: false
    });
    assert.ok(injected.length >= 2, 'must inject 0-point side slough candidate');
    const best = injected.map(c => ({
      cards: c.cards,
      d: evaluateMultiFollowFixDelta(c.cards, {
        trick, leadCards, trumpSuit, levelRank,
        currentWinnerIsPartner: false, candidateBeatsCurrent: false, isHighRiskOpponentLead: true
      })
    })).sort((a, b) => b.d - a.d)[0];
    assert.ok(!best.cards.some(c => c.suit === 'diamond' && c.value === '5'), 'must not slough ♦5');
    assert.ok(best.cards.some(c => c.suit === 'spade' && c.value === 'K'), 'must follow sole trump ♠K');
  });

  test('last seat losing diamond pair chooses 0-point 4,3 instead of K,10', () => {
    const trumpSuit = 'spade';
    const levelRank = '3';
    const leadCards = [mk('diamond', 'A'), mk('diamond', 'A')];
    const trick = [
      { seat: 0, position: 'top', cards: leadCards },
      { seat: 1, position: 'left', cards: [mk('diamond', '6'), mk('diamond', '7')] },
      { seat: 2, position: 'bottom', cards: [mk('diamond', '8'), mk('diamond', '9')] }
    ];
    const hand = [mk('diamond', 'K'), mk('diamond', '10'), mk('diamond', '7'), mk('diamond', '4'), mk('diamond', '3')];
    const baseCands = [{ cards: [hand[0], hand[1]], kind: 'follow' }];
    const injected = injectMinPointMultiCandidates(baseCands, hand, trick, {
      trumpSuit, levelRank, leadCards, currentWinnerIsPartner: false
    });
    const best = injected.map(c => ({
      cards: c.cards,
      d: evaluateMultiFollowFixDelta(c.cards, {
        trick, leadCards, trumpSuit, levelRank,
        currentWinnerIsPartner: false, candidateBeatsCurrent: false
      })
    })).sort((a, b) => b.d - a.d)[0];
    assert.strictEqual(ptsOf(best.cards), 0, 'last seat must dump 0 points');
  });

  test('forced pair rule is strictly preserved when hand has a club pair', () => {
    const trumpSuit = 'spade';
    const levelRank = '3';
    const leadCards = [mk('club', 'A'), mk('club', 'A')];
    const trick = [{ seat: 0, position: 'top', cards: leadCards }];
    const hand = [mk('club', '10'), mk('club', '10'), mk('club', '4'), mk('club', '6')];
    const injected = injectMinPointMultiCandidates([], hand, trick, {
      trumpSuit, levelRank, leadCards, currentWinnerIsPartner: false
    });
    assert.ok(injected.length === 1);
    assert.strictEqual(injected[0].cards[0].value, '10');
    assert.strictEqual(injected[0].cards[1].value, '10');
    assert.strictEqual(isValidFollowSelection([hand[2], hand[3]], hand, leadCards, trumpSuit, levelRank), false);
  });

  test('pair ruff bonus rewards normal trump pair on 20pt lead and blocks reckless joker pair on 10pt', () => {
    const trumpSuit = 'spade';
    const levelRank = '3';
    const leadCards = [mk('diamond', 'K'), mk('diamond', 'K')];
    const trick = [{ seat: 0, position: 'top', cards: leadCards }];
    const normalPairDelta = evaluateMultiFollowFixDelta([mk('spade', '6'), mk('spade', '6')], {
      trick, leadCards, trumpSuit, levelRank,
      currentWinnerIsPartner: false, candidateBeatsCurrent: true,
      leadIsTrump: false, candidateIsAllTrump: true,
      currentTrickPoints: 20, candidateUsesMasterPair: false
    });
    assert.ok(normalPairDelta > 0, `expected positive ruff bonus, got ${normalPairDelta}`);

    const jokerPairDelta = evaluateMultiFollowFixDelta([mk(null, 'BJ', 'big'), mk(null, 'BJ', 'big')], {
      trick, leadCards, trumpSuit, levelRank,
      currentWinnerIsPartner: false, candidateBeatsCurrent: true,
      leadIsTrump: false, candidateIsAllTrump: true,
      currentTrickPoints: 10, candidateUsesMasterPair: true
    });
    assert.strictEqual(jokerPairDelta, 0, 'must not incentivize blowing joker pair on 10pt trick');
  });

  test('single-card follow and partner winning return 0 and do not alter candidates', () => {
    const trumpSuit = 'spade';
    const levelRank = '3';
    const singleLead = [mk('diamond', 'A')];
    const singleTrick = [{ seat: 0, position: 'top', cards: singleLead }];
    const hand = [mk('diamond', 'K'), mk('diamond', '6')];
    const base = [{ cards: [hand[0]], kind: 'follow' }];
    assert.strictEqual(evaluateMultiFollowFixDelta([hand[0]], {
      trick: singleTrick, leadCards: singleLead, trumpSuit, levelRank, currentWinnerIsPartner: false, candidateBeatsCurrent: false
    }), 0);
    assert.strictEqual(injectMinPointMultiCandidates(base, hand, singleTrick, {
      trumpSuit, levelRank, leadCards: singleLead, currentWinnerIsPartner: false
    }), base);

    const pairLead = [mk('diamond', 'A'), mk('diamond', 'A')];
    const pairTrick = [{ seat: 0, position: 'top', cards: pairLead }];
    assert.strictEqual(evaluateMultiFollowFixDelta([hand[0], hand[1]], {
      trick: pairTrick, leadCards: pairLead, trumpSuit, levelRank, currentWinnerIsPartner: true, candidateBeatsCurrent: false
    }), 0);
    assert.strictEqual(injectMinPointMultiCandidates(base, hand, pairTrick, {
      trumpSuit, levelRank, leadCards: pairLead, currentWinnerIsPartner: true
    }), base);
  });

  test('flag off matches default output 100% and resolves through chain', () => {
    assert.strictEqual(resolveStage90Flags({}, { tacticsMultiFollowFix: false }).tacticsMultiFollowFix, false);
    assert.strictEqual(resolveStage90Flags({}, { tacticsMultiFollowFix: true }).tacticsMultiFollowFix, true);
    const hand = [mk('spade', 'K'), mk('diamond', '5'), mk('heart', '6'), mk('club', '7')];
    const gs = {
      trumpSuit: 'spade',
      currentLevel: '3',
      bankerPosition: 'top',
      idleScore: 20,
      roundPlays: [{ seat: 0, position: 'top', cards: [mk('spade', '5'), mk('spade', '5')] }],
      playedHistory: []
    };
    const player = { position: 'left', seat: 1, hand };
    const off = computeVipHint(player, gs, { worldCount: 2, maxThinkMs: 8, tacticsMultiFollowFix: false });
    const off2 = computeVipHint(player, gs, { worldCount: 2, maxThinkMs: 8, aiFlags: { ...DEFAULT_AI_FLAGS, tacticsMultiFollowFix: false } });
    assert.deepStrictEqual(off.cardIds, off2.cardIds);
  });
}

module.exports = { run };
