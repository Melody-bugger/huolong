/** Stage 110: fast-kernel differential tests vs authoritative rules.js & settlement.js (0 diffs). */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const rules = require('../../../games/huolong/rules');
const fk = require('../../../games/huolong/ai/fast-kernel');
const { createSettlementHandlers } = require('../../../games/huolong/settlement');

function makeRng(seed) {
let s = seed >>> 0;
return () => {
  s = (s * 1664525 + 1013904223) >>> 0;
  return s / 0x100000000;
};
}

function pickRandomSub(arr, k, rng) {
const copy = arr.slice();
for (let i = 0; i < k; i++) {
  const j = i + Math.floor(rng() * (copy.length - i));
  const t = copy[i]; copy[i] = copy[j]; copy[j] = t;
}
return copy.slice(0, k);
}

// rules.js exports no trick resolver. Invoke the real settlement handlers;
// suppress only delayed UI/turn scheduling, restoring the timer in finally.
function settlementOracle(trumpSuit, currentLevel, bottomCards = [], hands) {
let event;
const room = {
  players: ['top', 'left', 'bottom', 'right'].map((position, i) => ({
    name: `P${i}`, position, isBot: true, hand: hands ? hands[i] : [null]
  })),
  persistent: { scores: [0, 0], teamLevels: ['3', '3'] },
  gameState: { trumpSuit, currentLevel, bottomCards, bankerIndex: 0, idleScore: 0 }
};
const handlers = createSettlementHandlers({
  GAME: 'huolong', userStore: {},
  broadcastToRoom: (id, msg) => { event = msg; },
  broadcastRoomList() {}, mapPlayersForClient: () => [],
  clearPlayTurnTimer() {}, schedulePlayTurnTimer() {}, executeAutoPlay() {}
});
return {
  room,
  round(plays, leader) {
    room.gameState.roundPlays = plays.map((cards, i) => ({ playerIndex: (leader + i) & 3, cards }));
    const original = global.setTimeout;
    global.setTimeout = () => 0;
    try { handlers.endRound(room, 'kernel-test'); }
    finally { global.setTimeout = original; }
    assert.strictEqual(event.type, 'roundEnd');
    return event;
  },
  finish() {
    handlers.endGame(room, 'kernel-test');
    assert.strictEqual(event.type, 'gameEnd');
    return event;
  }
};
}

function run(test) {
test('Stage 110 size caps and encoding/make/unmake/roundtrip', () => {
  const kSize = fs.statSync(path.join(__dirname, '../../../games/huolong/ai/fast-kernel.js')).size;
  const tSize = fs.statSync(__filename).size;
  assert.ok(kSize <= 18 * 1024, `fast-kernel.js ${kSize}B > 18KB`);
  assert.ok(tSize <= 16 * 1024, `ai-fast-kernel.test.js ${tSize}B > 16KB`);

  const deck = rules.createDeck();
  const seen = new Uint8Array(54);
  for (const c of deck) {
    const id = fk.cardToId(c);
    assert.ok(id >= 0 && id <= 53);
    seen[id]++;
  }
  for (let id = 0; id < 54; id++) assert.strictEqual(seen[id], 3);

  const m1 = fk.encodeMove1(53);
  const m2 = fk.encodeMove2(40, 12);
  const m3 = fk.encodeMove3(51, 3, 19);
  for (const m of [m1, m2, m3]) assert.ok(m >= 0 && m < (1 << 20), 'encoding must fit in 20 bits');
  assert.strictEqual(fk.moveLen(m1), 1);
  assert.strictEqual(fk.moveLen(m2), 2);
  assert.strictEqual(fk.moveC0(m2), 12);
  assert.strictEqual(fk.moveC1(m2), 40);
  assert.strictEqual(fk.moveLen(m3), 3);
  assert.strictEqual(fk.moveC0(m3), 3);
  assert.strictEqual(fk.moveC1(m3), 19);
  assert.strictEqual(fk.moveC2(m3), 51);

  // Duplicate card round-trip must never claim the same instance twice
  const dupHand = deck.filter(c => c.suit === 'club' && c.value === '7');
  assert.strictEqual(dupHand.length, 3);
  const dupCode = fk.cardsToMoveCode(dupHand);
  const back = fk.moveCodeToCards(dupCode, dupHand);
  assert.strictEqual(back.length, 3);
  assert.strictEqual(new Set(back.map(c => c.id)).size, 3);

  // make/unmake conservation
  const counts = fk.cardsToCounts(deck.slice(0, 10));
  const snap = new Uint8Array(counts);
  const code = fk.cardsToMoveCode(deck.slice(0, 3));
  fk.applyMoveInPlace(counts, code);
  fk.undoMoveInPlace(counts, code);
  assert.deepStrictEqual(counts, snap);
});

test('Stage 110 differential: 2000 lead positions vs rules.validateLead', () => {
  const rng = makeRng(20261226);
  const deck = rules.createDeck();
  const outBuf = new Int32Array(256);
  const suits = ['spade', 'heart', 'diamond', 'club', null];
  for (let i = 0; i < 2000; i++) {
    const ts = suits[i % suits.length];
    const lvl = rules.LEVEL_ORDER[i % rules.LEVEL_ORDER.length];
    const meta = fk.createKernelMeta(ts, lvl);
    const hand = pickRandomSub(deck, 1 + (i % 15), rng);
    const counts = fk.cardsToCounts(hand);
    const n = fk.generateLegalLeadMoves(counts, meta, outBuf);
    const fkSet = new Set();
    for (let j = 0; j < n; j++) {
      const mc = outBuf[j];
      assert.ok(fk.classifyMove(mc, meta) !== fk.MOVE_TYPE.INVALID);
      const cards = fk.moveCodeToCards(mc, hand);
      assert.strictEqual(rules.validateLead(cards).ok, true);
      fkSet.add(mc);
    }
    // Exhaustive reference from hand counts
    const refSet = new Set();
    for (let id = 0; id < 54; id++) {
      if (counts[id] >= 1) refSet.add(fk.encodeMove1(id));
      if (counts[id] >= 2) refSet.add(fk.encodeMove2(id, id));
      if (counts[id] >= 3) refSet.add(fk.encodeMove3(id, id, id));
    }
    assert.strictEqual(fkSet.size, refSet.size);
    for (const m of refSet) assert.ok(fkSet.has(m));
  }
});

test('Stage 110 differential: 5000 follow samples + exhaustive <=9-card enumeration', () => {
  const rng = makeRng(110002);
  const deck = rules.createDeck();
  const outBuf = new Int32Array(512);
  let checkedLegal = 0;
  let checkedIllegal = 0;
  for (let i = 0; i < 5000; i++) {
    const ts = ['spade', 'heart', 'diamond', 'club', null][i % 5];
    const lvl = rules.LEVEL_ORDER[i % rules.LEVEL_ORDER.length];
    const meta = fk.createKernelMeta(ts, lvl);
    const handSize = 3 + (i % 7); // 3..9
    const sample = pickRandomSub(deck, handSize + 3, rng);
    const hand = sample.slice(0, handSize);
    const leadLen = 1 + (i % 3);
    const leadCard = sample[handSize];
    const leadCards = [];
    for (let k = 0; k < leadLen; k++) leadCards.push(leadCard);
    const leadCode = fk.cardsToMoveCode(leadCards);
    const counts = fk.cardsToCounts(hand);
    const gs = { trumpSuit: ts, currentLevel: lvl, roundPlays: [{ cards: leadCards }] };

    const cand = pickRandomSub(hand, leadLen, rng);
    const candCode = fk.cardsToMoveCode(cand);
    const rOk = rules.validatePlay(hand, cand.map(c => c.id), gs).ok;
    const kOk = fk.isLegalFollowMove(counts, leadCode, candCode, meta);
    assert.strictEqual(kOk, rOk, `sample#${i} mismatch: rOk=${rOk} kOk=${kOk}`);
    if (rOk) checkedLegal++; else checkedIllegal++;

    // Brute-force set comparison every 10th sample (500 full <=9-card hands)
    if (i % 10 === 0) {
      const n = fk.generateLegalFollowMoves(counts, leadCode, meta, outBuf);
      const fkSet = new Set();
      for (let j = 0; j < n; j++) fkSet.add(outBuf[j]);
      const refSet = new Set();
      const len = hand.length;
      if (leadLen === 1) {
        for (let a = 0; a < len; a++) {
          const c = [hand[a]];
          if (rules.validatePlay(hand, [hand[a].id], gs).ok) refSet.add(fk.cardsToMoveCode(c));
        }
      } else if (leadLen === 2) {
        for (let a = 0; a < len; a++) for (let b = a + 1; b < len; b++) {
          if (rules.validatePlay(hand, [hand[a].id, hand[b].id], gs).ok) refSet.add(fk.cardsToMoveCode([hand[a], hand[b]]));
        }
      } else {
        for (let a = 0; a < len; a++) for (let b = a + 1; b < len; b++) for (let c = b + 1; c < len; c++) {
          if (rules.validatePlay(hand, [hand[a].id, hand[b].id, hand[c].id], gs).ok) refSet.add(fk.cardsToMoveCode([hand[a], hand[b], hand[c]]));
        }
      }
      assert.strictEqual(fkSet.size, refSet.size, `enum size mismatch sample#${i}: fk=${fkSet.size} ref=${refSet.size}`);
      for (const m of refSet) assert.ok(fkSet.has(m), `enum missing move ${m} at sample#${i}`);
    }
  }
  assert.ok(checkedLegal > 0 && checkedIllegal > 0);
});

test('Stage 110 differential: 3000 trick winners and scores via real settlement', () => {
  const rng = makeRng(110003);
  const deck = rules.createDeck();
  for (let i = 0; i < 3000; i++) {
    const ts = ['spade', 'heart', 'diamond', 'club', null][i % 5];
    const lvl = rules.LEVEL_ORDER[i % rules.LEVEL_ORDER.length];
    const meta = fk.createKernelMeta(ts, lvl);
    const leadSeat = i % 4;
    const playLen = 1 + (i % 3);
    const sub = pickRandomSub(deck, 12, rng);
    const leadSingle = sub[0];
    const leadCards = [];
    for (let k = 0; k < playLen; k++) leadCards.push(leadSingle);
    const plays = [leadCards, sub.slice(3, 3 + playLen), sub.slice(6, 6 + playLen), sub.slice(9, 9 + playLen)];
    const m0 = fk.cardsToMoveCode(plays[0]);
    const m1 = fk.cardsToMoveCode(plays[1]);
    const m2 = fk.cardsToMoveCode(plays[2]);
    const m3 = fk.cardsToMoveCode(plays[3]);
    const kRes = fk.resolveTrickWinner(m0, m1, m2, m3, leadSeat, meta);
    const oRes = settlementOracle(ts, lvl).round(plays, leadSeat);
    assert.strictEqual(kRes & 3, oRes.winner, `winner mismatch#${i}`);
    assert.strictEqual(kRes >>> 2, oRes.roundScore, `points mismatch#${i}`);
  }

});

test('Stage 110 differential: 50 full random games (39x4+6=300 pts + end-to-end kouDi settlement parity)', () => {
  const rng = makeRng(110004);
  const baseDeck = rules.createDeck();
  const leadBuf = new Int32Array(256);
  const folBuf = new Int32Array(512);
  let kouDiGames = 0;
  let holdGames = 0;
  for (let g = 0; g < 50; g++) {
    const ts = ['spade', 'heart', 'diamond', 'club'][g % 4];
    const lvl = rules.LEVEL_ORDER[g % rules.LEVEL_ORDER.length];
    const meta = fk.createKernelMeta(ts, lvl);
    const deck = baseDeck.slice();
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const t = deck[i]; deck[i] = deck[j]; deck[j] = t;
    }
    const hands = [new Uint8Array(54), new Uint8Array(54), new Uint8Array(54), new Uint8Array(54)];
    for (let s = 0; s < 4; s++) fk.cardsToCounts(deck.slice(s * 39, (s + 1) * 39), hands[s]);
    const bottomSlice = deck.slice(156, 162);
    const bottomCounts = fk.cardsToCounts(bottomSlice);
    const oracleBottomPts = bottomSlice.reduce((sum, c) => sum + rules.getCardScore(c.value), 0);
    const oracleHands = Array.from({ length: 4 }, (_, s) => deck.slice(s * 39, (s + 1) * 39));
    const oracle = settlementOracle(ts, lvl, bottomSlice, oracleHands);
    let leader = 0;
    let totalPts = 0;
    let kernelIdlePts = 0;
    let oracleIdlePts = 0;
    let lastWinner = 0;
    let oracleLastWinner = 0;
    let lastWinMove = 0;
    let tricks = 0;
    while (true) {
      const ln = fk.generateLegalLeadMoves(hands[leader], meta, leadBuf);
      if (ln === 0) break;
      assert.strictEqual(leader, oracleLastWinner);
      const m0 = leadBuf[Math.floor(rng() * ln)];
      fk.applyMoveInPlace(hands[leader], m0);
      const ms = [m0, 0, 0, 0];
      for (let off = 1; off < 4; off++) {
        const seat = (leader + off) & 3;
        const fn = fk.generateLegalFollowMoves(hands[seat], m0, meta, folBuf, 64);
        assert.ok(fn > 0);
        const fm = folBuf[Math.floor(rng() * fn)];
        assert.strictEqual(fk.isLegalFollowMove(hands[seat], m0, fm, meta), true);
        fk.applyMoveInPlace(hands[seat], fm);
        ms[off] = fm;
      }
      const plays = ms.map((move, off) => {
        const seat = (leader + off) & 3;
        const hand = oracleHands[seat];
        const cards = fk.moveCodeToCards(move, hand);
        assert.strictEqual(cards.length, fk.moveLen(move));
        const legal = off === 0 ? rules.validateLead(cards) : rules.validatePlay(hand,
          cards.map(c => c.id), { trumpSuit: ts, currentLevel: lvl, roundPlays: [{ cards: fk.moveCodeToCards(m0, oracleHands[leader]) }] });
        assert.strictEqual(legal.ok, true);
        return cards;
      });
      for (let off = 0; off < 4; off++) {
        const hand = oracleHands[(leader + off) & 3];
        for (const c of plays[off]) {
          const index = hand.findIndex(h => h.id === c.id);
          assert.ok(index >= 0);
          hand.splice(index, 1);
        }
      }
      const round = oracle.round(plays, leader);
      oracleLastWinner = round.winner;
      if (!round.winnerIsBankerTeam) oracleIdlePts += round.roundScore;
      assert.strictEqual(round.idleScore, oracleIdlePts);
      const wr = fk.resolveTrickWinner(ms[0], ms[1], ms[2], ms[3], leader, meta);
      const winSeat = wr & 3;
      const tPts = wr >>> 2;
      assert.strictEqual(winSeat, oracleLastWinner, `game#${g} trick#${tricks} winner`);
      assert.strictEqual(tPts, round.roundScore, `game#${g} trick#${tricks} points`);
      const winOff = (winSeat - leader) & 3;
      lastWinner = winSeat;
      lastWinMove = ms[winOff];
      if ((winSeat & 1) === 1) kernelIdlePts += tPts;
      assert.strictEqual(kernelIdlePts, oracleIdlePts);
      leader = winSeat;
      totalPts += tPts;
      tricks++;
    }
    const winnerIsDefender = (lastWinner & 1) === 1;
    const kBonus = fk.computeBottomBonus(lastWinMove, bottomCounts, winnerIsDefender, meta);
    assert.strictEqual(oracle.room.gameState.currentTurn, oracleLastWinner);
    const final = oracle.finish();
    assert.strictEqual(winnerIsDefender, final.kouDi);
    if (final.kouDi) kouDiGames++; else holdGames++;
    assert.strictEqual(kBonus, final.idleScore - oracleIdlePts, `game#${g} bottom bonus mismatch`);
    assert.strictEqual(kernelIdlePts + kBonus, final.idleScore, `game#${g} final idleScore mismatch`);
    assert.strictEqual(totalPts + oracleBottomPts, 300, `game#${g} score conservation failed`);
    assert.ok(tricks >= 13 && tricks <= 39);
    for (let s = 0; s < 4; s++) {
      let rem = 0;
      for (let id = 0; id < 54; id++) rem += hands[s][id];
      assert.strictEqual(rem, 0, `seat ${s} hand not empty`);
      assert.strictEqual(oracleHands[s].length, 0);
    }
  }
  assert.ok(kouDiGames > 0 && holdGames > 0, `expected both kouDi and hold games (kouDi=${kouDiGames}, hold=${holdGames})`);
  console.log(`  Stage 110.1: 50 games kouDi=${kouDiGames} hold=${holdGames}`);
});

test('Stage 110.1 real settlement: six bottom scenarios single/pair/triple/zero/hold/other idle seat', () => {
  const deck = rules.createDeck();
  const meta = fk.createKernelMeta('spade', '3');
  const scenarios = [
    ['idle single 25', 1, 1, ['K', '10', '5', '6', '7', '8'], 25, true],
    ['idle pair 40', 2, 1, ['K', 'K', '10', '10', '6', '7'], 40, true],
    ['idle triple 15', 3, 1, ['5', '5', '5', '6', '7', '8'], 15, true],
    ['zero bottom', 1, 1, ['4', '6', '7', '8', '9', 'J'], 0, true],
    ['banker hold 35', 1, 0, ['K', '10', '10', '5', '6', '7'], 35, false],
    ['other idle seat', 1, 3, ['K', '10', '5', '6', '7', '8'], 25, true]
  ];
  for (const [name, len, winner, values, bottomScore, kouDi] of scenarios) {
    const used = new Set();
    const take = (suit, value, n) => Array.from({ length: n }, () => {
      const card = deck.find(c => c.suit === suit && c.value === value && !used.has(c.id));
      assert.ok(card, name);
      used.add(card.id);
      return card;
    });
    const bottom = values.map(v => take('club', v, 1)[0]);
    const plays = Array.from({ length: 4 }, (_, seat) => take('spade', seat === winner ? 'A' : ['4', '6', '7', '8'][seat], len));
    const oracle = settlementOracle('spade', '3', bottom);
    // Nonzero prior score detects dropped or double-counted accumulated points.
    oracle.room.gameState.idleScore = 70;
    const round = oracle.round(plays, 0);
    const moves = plays.map(fk.cardsToMoveCode);
    const wr = fk.resolveTrickWinner(...moves, 0, meta);
    assert.strictEqual(round.winner, winner, name);
    assert.strictEqual(wr & 3, round.winner, name);
    assert.strictEqual(wr >>> 2, round.roundScore, name);
    const kernelIdlePts = 70 + ((wr & 1) ? wr >>> 2 : 0);
    const final = oracle.finish();
    const bonus = fk.computeBottomBonus(moves[winner], fk.cardsToCounts(bottom), (wr & 1) === 1, meta);
    assert.strictEqual(final.bottomScore, bottomScore, name);
    assert.strictEqual(final.kouDi, kouDi, name);
    assert.strictEqual(final.idleScore, 70 + (kouDi ? bottomScore : 0), name);
    assert.strictEqual(kernelIdlePts + bonus, final.idleScore, name);
  }
});
}

module.exports = { run };
