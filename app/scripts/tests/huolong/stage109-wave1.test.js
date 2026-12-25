/**
 * Stage 109 Wave 1：领出仅允许单张/单对/单三张，禁止拖拉机与甩牌（规则/服务端/前端同口径）
 */
'use strict';
const assert = require('assert');
const rules = require('../../../games/huolong/rules');
const env = require('../../../games/huolong/env');
const { createTurnFlow } = require('../../../games/huolong/turn-flow');

const LEAD_ERROR = '仅允许出单张、单对或单三张，禁止拖拉机和甩牌';

function card(id, suit, value) {
  const isJoker = suit === 'joker';
  const jokerType = value === 'BJ' ? 'big' : (value === 'SJ' ? 'small' : undefined);
  return { id, suit, value, isJoker, jokerType };
}

function makeTurnFlow(room, sent) {
  return createTurnFlow({
    rooms: { r1: room },
    GAME: 'huolong',
    userStore: {},
    antiCheat: null,
    replayStore: null,
    sendTo(_ws, msg) { sent.push(msg); },
    broadcastToRoom() {},
    broadcastRoomList() {},
    mapPlayersForClient: () => [],
    getEffectiveDealWeight: () => 1,
    bottomCardsClientPayload: () => ({ bottomVisible: false, peekBottomCards: [] }),
    getTeamOfPlayer: () => 0,
    getNextPlayerBySeat: (_r, i) => (i + 1) % 4,
    isMainCard: rules.isMainCard,
    getSuitForNthJoker: () => 'spade',
    countBigJokersInHand: () => 0,
    takeBigJokersFromHand: () => [],
    pickCardsFromBottomForJokerClaim: () => ({ taken: [], remaining: [] }),
    drawWeightedCardFromDeck: () => null,
    createDeck: () => [],
    shuffle: (a) => a,
    getAutoBuryCards: () => [],
    getAutoPlayCards: () => [],
    getHintCards: () => ({ cardIds: [], strategy: 'basic', analysis: null }),
    shouldBotDeclareJoker: () => null,
    getAutoJokerClaimCount: () => 0,
    createSettlementHandlers: () => ({ endRound() {}, endGame() {} }),
    BOT_DEAL_WEIGHT: 1,
    bindPlayerAccount() {},
    SUIT_NAMES: rules.SUIT_NAMES,
    SUITS: rules.SUITS,
    monitorEventLoopDelay: () => ({ enable() {}, reset() {}, percentile() { return 0; } }),
    QUICK_CHAT_PHRASES: {}
  });
}

function run(test) {
  test('Stage109 领出白名单：单张/单对/单三张（含双大王、三大王、同花色三张级牌）合法', () => {
    const single = [card('hA', 'heart', 'A')];
    const pair = [card('hK1', 'heart', 'K'), card('hK2', 'heart', 'K')];
    const triple = [card('c9-1', 'club', '9'), card('c9-2', 'club', '9'), card('c9-3', 'club', '9')];
    const pairBigJokers = [card('bj1', 'joker', 'BJ'), card('bj2', 'joker', 'BJ')];
    const tripleBigJokers = [card('bj1', 'joker', 'BJ'), card('bj2', 'joker', 'BJ'), card('bj3', 'joker', 'BJ')];
    const tripleLevel = [
      card('h7-1', 'heart', '7'), card('h7-2', 'heart', '7'), card('h7-3', 'heart', '7')
    ];
    const gs = { trumpSuit: 'heart', currentLevel: '7', roundPlays: [] };

    assert.deepStrictEqual(rules.validateLead(single), { ok: true, type: 'single' });
    assert.deepStrictEqual(rules.validateLead(pair), { ok: true, type: 'pair' });
    assert.deepStrictEqual(rules.validateLead(triple), { ok: true, type: 'triple' });
    assert.deepStrictEqual(rules.validateLead(pairBigJokers), { ok: true, type: 'pair' });
    assert.deepStrictEqual(rules.validateLead(tripleBigJokers), { ok: true, type: 'triple' });
    assert.deepStrictEqual(rules.validateLead(tripleLevel), { ok: true, type: 'triple' });
    assert.strictEqual(env.validatePlay(single, ['hA'], gs), true);
    assert.strictEqual(env.validatePlay(pair, ['hK1', 'hK2'], gs), true);
    assert.strictEqual(env.validatePlay(tripleBigJokers, ['bj1', 'bj2', 'bj3'], gs), true);

    // 非对子：大王+小王、异花色同点数级牌均不是对子
    assert.strictEqual(rules.validateLead([card('bj1', 'joker', 'BJ'), card('sj1', 'joker', 'SJ')]).ok, false);
    assert.strictEqual(rules.validateLead([card('h7-1', 'heart', '7'), card('s7-1', 'spade', '7')]).ok, false);
  });

  test('Stage109 领出拒绝：连对拖拉机（含主牌连对）', () => {
    const tractor = [
      card('hK1', 'heart', 'K'), card('hK2', 'heart', 'K'),
      card('hA1', 'heart', 'A'), card('hA2', 'heart', 'A')
    ];
    const mainTractor = [
      card('sK1', 'spade', 'K'), card('sK2', 'spade', 'K'),
      card('sA1', 'spade', 'A'), card('sA2', 'spade', 'A')
    ];
    const gs = { trumpSuit: 'spade', currentLevel: '3', roundPlays: [] };

    const res = rules.validateLead(tractor);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.error, LEAD_ERROR);
    assert.strictEqual(rules.classifyPlay(tractor), 'tractor');
    assert.strictEqual(rules.classifyPlay(mainTractor), 'tractor');
    assert.strictEqual(rules.validateLead(mainTractor).ok, false);
    assert.strictEqual(env.validatePlay(tractor, tractor.map(c => c.id), gs), false);
    assert.strictEqual(env.validatePlay(mainTractor, mainTractor.map(c => c.id), gs), false);
  });

  test('Stage109 领出拒绝：连三拖拉机（6张）与甩牌', () => {
    const tractor3 = [
      card('hK1', 'heart', 'K'), card('hK2', 'heart', 'K'), card('hK3', 'heart', 'K'),
      card('hA1', 'heart', 'A'), card('hA2', 'heart', 'A'), card('hA3', 'heart', 'A')
    ];
    const throwMixed = [
      card('hA1', 'heart', 'A'), card('hK1', 'heart', 'K'), card('hK2', 'heart', 'K')
    ];
    const throwUnlinked = [card('hA1', 'heart', 'A'), card('h9-1', 'heart', '9')];
    const gs = { trumpSuit: 'spade', currentLevel: '3', roundPlays: [] };

    assert.strictEqual(rules.classifyPlay(tractor3), 'tractor3');
    assert.strictEqual(rules.validateLead(tractor3).ok, false);
    assert.strictEqual(rules.validateLead(tractor3).error, LEAD_ERROR);
    assert.strictEqual(rules.classifyPlay(throwMixed), 'throw');
    assert.strictEqual(rules.validateLead(throwMixed).error, LEAD_ERROR);
    assert.strictEqual(rules.classifyPlay(throwUnlinked), 'throw');
    assert.strictEqual(rules.validateLead(throwUnlinked).error, LEAD_ERROR);
    assert.strictEqual(env.validatePlay(tractor3, tractor3.map(c => c.id), gs), false);
    assert.strictEqual(env.validatePlay(throwMixed, throwMixed.map(c => c.id), gs), false);
    assert.strictEqual(env.validatePlay(throwUnlinked, throwUnlinked.map(c => c.id), gs), false);
  });

  test('Stage109 跟牌缺门垫牌合法：对手领三张，单张同门+外门凑足3张', () => {
    const lead = [
      card('cK1', 'club', 'K'), card('cK2', 'club', 'K'), card('cK3', 'club', 'K')
    ];
    const hand = [
      card('c4', 'club', '4'), card('d6', 'diamond', '6'), card('h8', 'heart', '8')
    ];
    const gs = {
      trumpSuit: 'spade',
      currentLevel: '3',
      roundPlays: [{ position: 'top', cards: lead }]
    };
    const res = rules.validatePlay(hand, hand.map(c => c.id), gs);
    assert.strictEqual(res.ok, true);
    assert.strictEqual(env.validatePlay(hand, hand.map(c => c.id), gs), true);
  });

  test('Stage109 服务端 handlePlayCards 领出直接拒绝拖拉机/甩牌且不推进回合', () => {
    const hand = [
      card('hK1', 'heart', 'K'), card('hK2', 'heart', 'K'),
      card('hA1', 'heart', 'A'), card('hA2', 'heart', 'A'),
      card('h9-1', 'heart', '9')
    ];
    const ws = { roomId: 'r1', playerName: 'p1' };
    const room = {
      players: [{ ws, name: 'p1', position: 'bottom', hand }],
      gameState: {
        phase: 'playing',
        currentTurn: 0,
        trumpSuit: 'spade',
        currentLevel: '3',
        roundPlays: [],
        playedHistory: [],
        idleScore: 0
      }
    };
    const sent = [];
    const tf = makeTurnFlow(room, sent);
    tf.handlePlayCards(ws, { cardIds: ['hK1', 'hK2', 'hA1', 'hA2'] });
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].type, 'error');
    assert.strictEqual(sent[0].message, LEAD_ERROR);
    assert.strictEqual(room.gameState.roundPlays.length, 0);
    assert.strictEqual(room.gameState.currentTurn, 0);
    assert.strictEqual(room.players[0].hand.length, 5);

    sent.length = 0;
    tf.handlePlayCards(ws, { cardIds: ['hA1', 'h9-1'] });
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].type, 'error');
    assert.strictEqual(sent[0].message, LEAD_ERROR);
    assert.strictEqual(room.gameState.roundPlays.length, 0);
    assert.strictEqual(room.players[0].hand.length, 5);
  });
}

module.exports = { run };
