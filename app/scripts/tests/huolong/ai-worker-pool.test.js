/**
 * 攉龙 AI 独立线程池 / 闲家隔离 / 复盘标签专项单测（Stage 93 Task 4）
 * 独立运行：node app/scripts/tests/huolong/ai-worker-pool.test.js
 * 被统一入口 test-huolong-rules.js require 自动发现时：导出 run(test)，同步 spawn 本文件确保异步测试被等待并纳入计数。
 */
'use strict';
const assert = require('assert');
const cp = require('child_process');
const { monitorEventLoopDelay } = require('perf_hooks');
const rules = require('../../../games/huolong/rules');
const env = require('../../../games/huolong/env');
const bot = require('../../../games/huolong/bot');
const aiReview = require('../../../games/huolong/ai-review');
const aiWorker = require('../../../games/huolong/ai-worker');
const pool = require('../../../games/huolong/ai-worker-pool');

const SEAT = ['top', 'left', 'bottom', 'right'];
const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

function leaderStateFromDeck(seatCards, otherCards, bottomCards) {
  // 兼容 require 多次：每个场景独立创建牌，确保 id 唯一
  const deck = rules.createDeck();
  const used = new Set();
  const pick = (spec) => {
    const idx = deck.findIndex((c) => !used.has(c.id) && c.suit === spec.suit && c.value === spec.value);
    if (idx < 0) throw new Error(`牌堆中无可用牌 ${spec.suit}${spec.value}`);
    const c = deck[idx];
    used.add(c.id);
    return { ...c };
  };
  const hand = (specs) => specs.map(pick);
  const hands = [
    hand(seatCards[0] || []),
    hand(seatCards[1] || []),
    hand(seatCards[2] || []),
    hand(seatCards[3] || [])
  ];
  const bottom = hand(bottomCards || []);
  void otherCards;
  return { hands, bottom };
}

function makeReplay({ bankerSeat, trumpSuit, trumpRank, initialHands, bottomCards, tricks }) {
  return {
    version: 1,
    players: SEAT.map((p, s) => ({ seat: s, name: p, isBot: false })),
    bankerSeat,
    trumpSuit,
    trumpRank,
    bottomCards,
    initialHands,
    tricks,
    settlement: {}
  };
}

function gradeOf(delta) {
  if (delta <= 3) return 'good';
  if (delta <= 12) return 'inaccuracy';
  if (delta <= 25) return 'mistake';
  return 'blunder';
}

// ==================== 1. 16 桌并发不降级 + 主线程卡顿 <25ms + Worker eventLoopLagMs=0 ====================
test('test_worker_pool_multi_table_no_degrade', async () => {
  pool.initPool(4);
  // 预热：避免 Worker 首次加载 hint-ai/value-model 冷启动抖动污染卡顿采样
  const warmState = env.reset(20261224);
  await pool.requestAiDecision({
    type: 'bottom',
    payload: { player: { hand: [...warmState.hands.top, ...warmState.bottomCards] }, gs: { trumpSuit: warmState.trumpSuit, currentLevel: warmState.currentLevel } }
  }, { timeoutMs: 5000 });

  const tables = [];
  for (let t = 0; t < 16; t++) {
    const state = env.reset(20261224 + t);
    const view = env.getView(state, 'top');
    const gsPlay = {
      ...view,
      trumpSuit: state.trumpSuit,
      trumpRank: state.currentLevel,
      currentLevel: state.currentLevel,
      bankerSeat: 0,
      bankerPosition: 'top',
      mySeat: 0,
      eventLoopLagMs: 0
    };
    tables.push([
      {
        type: 'bottom',
        payload: {
          player: { hand: [...state.hands.top, ...state.bottomCards] },
          gs: { trumpSuit: state.trumpSuit, currentLevel: state.currentLevel }
        }
      },
      {
        type: 'bid',
        payload: {
          player: { position: 'top', seat: 0, hand: state.hands.top.map((c) => ({ ...c })) },
          gs: { currentLevel: state.currentLevel, declarer: null, enableBid: true }
        }
      },
      {
        type: 'play',
        payload: {
          player: { position: 'top', seat: 0, hand: state.hands.top.map((c) => ({ ...c })) },
          gs: gsPlay,
          options: { isVip: true, algoVersion: 'v5', maxThinkMs: 18, worldCount: 8 }
        }
      }
    ]);
  }
  const requests = [];
  for (const t of tables) for (const req of t) requests.push(req);

  // 主线程事件循环卡顿采样：perf_hooks 高精度 5ms 窗口（避免 Windows setInterval 15.6ms 量化把空闲抖动误计为卡顿）
  const lagMonitor = monitorEventLoopDelay({ resolution: 5 });
  lagMonitor.reset();
  lagMonitor.enable();

  let settled;
  try {
    settled = await Promise.allSettled(requests.map((req) => pool.requestAiDecision(req, { timeoutMs: 1500 })));
  } finally {
    lagMonitor.disable();
  }
  const maxLag = lagMonitor.max / 1e6;

  let degraded = 0;
  let rejected = 0;
  settled.forEach((r, idx) => {
    const req = requests[idx];
    if (r.status !== 'fulfilled') { rejected++; return; }
    const val = r.value;
    if (!val || val.degraded) { degraded++; return; }
    if (req.type === 'bottom') {
      assert.ok(Array.isArray(val) && val.length === 6, `桌 ${idx} 埋底应返回 6 张，实际 ${JSON.stringify(val)}`);
    } else if (req.type === 'bid') {
      assert.ok(val && typeof val.action === 'string', `桌 ${idx} 叫主应返回 action，实际 ${JSON.stringify(val)}`);
    } else if (req.type === 'play') {
      assert.ok(Array.isArray(val.cardIds) && val.cardIds.length > 0, `桌 ${idx} 出牌应返回 cardIds，实际 ${JSON.stringify(val)}`);
    }
  });
  assert.strictEqual(rejected, 0, `16 桌并发不应有超时/失败，实际 rejected=${rejected}`);
  assert.strictEqual(degraded, 0, `16 桌并发不应降级，实际 degraded=${degraded}`);
  assert.ok(maxLag < 25, `主线程最大事件循环卡顿应 <25ms，实测 ${maxLag.toFixed(2)}ms`);
  console.log(`    [metric] tables=16 requests=${requests.length} rejected=${rejected} degraded=${degraded} maxEventLoopLagMs=${maxLag.toFixed(2)} (monitorEventLoopDelay resolution=5ms)`);

  // Worker 内 eventLoopLagMs=0 检查：主线程传 99999 会跳过 endgame PIMC，Worker 固定 0 后应出 endgame PIMC
  let state = env.reset(1);
  let rng = 100;
  const rnd = () => { rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0; return rng / 4294967296; };
  let found = null;
  while (state.phase === 'playing') {
    const pos = state.currentTurnPos;
    const hand = state.hands[pos];
    const acts = env.getLegalActions(state, pos);
    if (!found && hand.length <= 5 && acts.length >= 2) {
      const view = env.getView(state, pos);
      const gsBase = {
        ...view,
        trumpSuit: state.trumpSuit,
        trumpRank: state.currentLevel,
        currentLevel: state.currentLevel,
        bankerSeat: 0,
        bankerPosition: 'top',
        mySeat: SEAT.indexOf(pos),
        roundPlays: view.roundPlays,
        playedHistory: view.playedHistory
      };
      const opts = {
        isVip: true,
        algoVersion: 'v5',
        maxThinkMs: 500,
        aiFlags: { tactics: true, bid: true, bayesian: true, equivTt: true, endgamePimc: true, midPimc: false }
      };
      const syncZero = bot.getHintCards({ position: pos, seat: SEAT.indexOf(pos), hand }, { ...gsBase, eventLoopLagMs: 0 }, opts);
      if (syncZero.analysis && syncZero.analysis.pimcMode === 'endgame') {
        found = { pos, seat: SEAT.indexOf(pos), hand: hand.map((c) => ({ ...c })), gsBase, opts, expected: syncZero.cardIds };
        break;
      }
    }
    const act = acts[Math.floor(rnd() * acts.length)];
    state = env.step(state, pos, act);
  }
  assert.ok(found, '应能定位到 endgame PIMC 可出解的局面');
  const workerRes = await pool.requestAiDecision({
    type: 'play',
    payload: {
      player: { position: found.pos, seat: found.seat, hand: found.hand },
      gs: { ...found.gsBase, eventLoopLagMs: 99999 },
      options: found.opts
    }
  }, { timeoutMs: 5000 });
  assert.ok(workerRes && !workerRes.degraded, 'Worker endgame PIMC 请求不应降级');
  assert.strictEqual(workerRes.analysis && workerRes.analysis.pimcMode, 'endgame', 'Worker 内 eventLoopLagMs 必须固定为 0（否则 lag=99999 会跳过 endgame PIMC）');
  assert.deepStrictEqual(workerRes.cardIds, found.expected, 'Worker 出牌与主线程 lag=0 一致');
});

// ==================== 2. 闲家隔离（含 review 类型 + belief.bottomCards 脱敏） ====================
test('test_worker_pool_stale_and_isolation', async () => {
  pool.initPool(4);
  // 2.1 构造真实局面：top 首攻后轮到闲家 left（seat1）
  const state0 = env.reset(20261224);
  const topActs = env.getLegalActions(state0, 'top');
  const state = env.step(state0, 'top', topActs[0]);
  const idlePos = state.currentTurnPos;
  assert.strictEqual(idlePos, 'left', '测试夹具应轮到闲家 left');
  const idleSeat = SEAT.indexOf(idlePos);
  const idleView = env.getView(state, idlePos);
  const realBottom = state.bottomCards.map((c) => ({ ...c }));
  const fakeBottom = rules.createDeck().slice(0, 6).map((c) => ({ ...c }));
  const baseGs = {
    ...idleView,
    trumpSuit: state.trumpSuit,
    trumpRank: state.currentLevel,
    currentLevel: state.currentLevel,
    bankerSeat: 0,
    bankerPosition: 'top',
    mySeat: idleSeat,
    roundPlays: idleView.roundPlays,
    playedHistory: idleView.playedHistory,
    eventLoopLagMs: 0
  };
  const idlePlayer = { position: idlePos, seat: idleSeat, hand: state.hands[idlePos].map((c) => ({ ...c })) };
  const opts = { isVip: true, algoVersion: 'v5', maxThinkMs: 99999, worldCount: 8 };

  // Worker 侧硬脱敏函数直接断言：闲家 gs.bottomCards / gs.belief.bottomCards / replayData.bottomCards 均清空；庄家保留
  const pIdle = {
    player: idlePlayer,
    gs: { ...baseGs, bottomCards: realBottom, belief: { bottomCards: realBottom } },
    belief: { bottomCards: realBottom }
  };
  aiWorker.sanitizeBottomPayload(pIdle);
  assert.strictEqual(pIdle.gs.bottomCards, null, '闲家 gs.bottomCards 必须脱敏为 null');
  assert.strictEqual(pIdle.gs.belief.bottomCards, null, '闲家 gs.belief.bottomCards 必须脱敏为 null');
  assert.strictEqual(pIdle.belief.bottomCards, null, '闲家 payload.belief.bottomCards 必须脱敏为 null');
  const pBanker = { gs: { mySeat: 0, bankerSeat: 0, bottomCards: realBottom, belief: { bottomCards: realBottom } } };
  aiWorker.sanitizeBottomPayload(pBanker);
  assert.strictEqual(pBanker.gs.bottomCards, realBottom, '庄家 bottomCards 不应被脱敏');
  assert.strictEqual(pBanker.gs.belief.bottomCards, realBottom, '庄家 belief.bottomCards 不应被脱敏');

  // 2.2 闲家出牌：带真实 bottomCards / 假 bottomCards / null 三者结果完全一致（Worker 硬脱敏）
  const reqPlay = (bc) => ({
    type: 'play',
    payload: {
      player: idlePlayer,
      gs: { ...baseGs, bottomCards: bc, belief: { bottomCards: bc } },
      options: opts
    }
  });
  const [playReal, playNull, playFake] = await Promise.all([
    pool.requestAiDecision(reqPlay(realBottom), { timeoutMs: 5000 }),
    pool.requestAiDecision(reqPlay(null), { timeoutMs: 5000 }),
    pool.requestAiDecision(reqPlay(fakeBottom), { timeoutMs: 5000 })
  ]);
  assert.ok(playReal && !playReal.degraded && Array.isArray(playReal.cardIds), '闲家出牌 worker 返回有效');
  assert.deepStrictEqual(playReal, playNull, '闲家带真实 bottomCards 与 null 结果必须完全一致');
  assert.deepStrictEqual(playReal, playFake, '闲家带真实 bottomCards 与假底牌结果必须完全一致（Worker 脱敏）');

  // 2.3 bankerSeat 视角请求仍可用（top 首攻局面）
  const bankerView = env.getView(state0, 'top');
  const bankerGs = {
    ...bankerView,
    trumpSuit: state0.trumpSuit,
    trumpRank: state0.currentLevel,
    currentLevel: state0.currentLevel,
    bankerSeat: 0,
    bankerPosition: 'top',
    mySeat: 0,
    roundPlays: bankerView.roundPlays,
    playedHistory: bankerView.playedHistory,
    bottomCards: state0.bottomCards.map((c) => ({ ...c })),
    eventLoopLagMs: 0
  };
  const bankerRes = await pool.requestAiDecision({
    type: 'play',
    payload: {
      player: { position: 'top', seat: 0, hand: state0.hands.top.map((c) => ({ ...c })) },
      gs: bankerGs,
      options: opts
    }
  }, { timeoutMs: 5000 });
  assert.ok(bankerRes && !bankerRes.degraded && Array.isArray(bankerRes.cardIds) && bankerRes.cardIds.length > 0, '庄家视角 worker 出牌正常');

  // 2.4 review 类型闲家隔离：真实 bottomCards / 假底牌 / null → step 与 summary 结果完全一致
  const used = new Set();
  const pickCard = (suit, value) => {
    const deck = rules.createDeck();
    const c = deck.find((x) => x.suit === suit && x.value === value && !used.has(x.id));
    used.add(c.id);
    return { ...c };
  };
  const hands = [
    [pickCard('heart', '10'), pickCard('heart', '9')],
    [pickCard('spade', '4'), pickCard('spade', '5'), pickCard('club', '6')],
    [pickCard('heart', '8'), pickCard('club', '9')],
    [pickCard('heart', 'A'), pickCard('club', '8')]
  ];
  const bottom = [pickCard('diamond', '3'), pickCard('diamond', '4'), pickCard('diamond', '5'), pickCard('diamond', '6'), pickCard('diamond', '7'), pickCard('diamond', '8')];
  const replayBase = makeReplay({
    bankerSeat: 2,
    trumpSuit: 'spade',
    trumpRank: '3',
    initialHands: hands,
    bottomCards: bottom,
    tricks: [
      { index: 0, leader: 0, plays: [{ seat: 0, cards: [{ suit: 'heart', value: '9' }] }, { seat: 1, cards: [{ suit: 'club', value: '6' }] }, { seat: 2, cards: [{ suit: 'heart', value: '8' }] }, { seat: 3, cards: [{ suit: 'club', value: '8' }] }], winner: 1, trickPoints: 0, idleScoreAfter: 0 },
      { index: 1, leader: 0, plays: [{ seat: 0, cards: [{ suit: 'heart', value: '10' }] }, { seat: 1, cards: [{ suit: 'club', value: '4' }] }], winner: 0, trickPoints: 10, idleScoreAfter: 0 }
    ]
  });
  // 上面 hands[1] 没有 club4，补一张到 hands[1] 的实际出牌中以免重建冲突
  hands[1].push({ ...pickCard('club', '4') });
  const reqReviewStep = (bc) => ({
    type: 'review',
    payload: {
      mode: 'step',
      replayData: { ...replayBase, bottomCards: bc },
      seat: 1,
      trickIndex: 1,
      playIndex: 1
    }
  });
  const [stepReal, stepNull, stepFake] = await Promise.all([
    pool.requestAiDecision(reqReviewStep(bottom), { timeoutMs: 5000 }),
    pool.requestAiDecision(reqReviewStep(null), { timeoutMs: 5000 }),
    pool.requestAiDecision(reqReviewStep(fakeBottom), { timeoutMs: 5000 })
  ]);
  assert.ok(stepReal && !stepReal.degraded, 'review step 应返回结果');
  assert.deepStrictEqual(stepReal, stepNull, 'review 闲家带真实 bottomCards 与 null 结果必须完全一致');
  assert.deepStrictEqual(stepReal, stepFake, 'review 闲家带真实 bottomCards 与假底牌结果必须完全一致');
  const reqReviewSummary = (bc) => ({
    type: 'review',
    payload: { mode: 'summary', replayData: { ...replayBase, bottomCards: bc }, seat: 1 }
  });
  const [sumReal, sumNull] = await Promise.all([
    pool.requestAiDecision(reqReviewSummary(bottom), { timeoutMs: 5000 }),
    pool.requestAiDecision(reqReviewSummary(null), { timeoutMs: 5000 })
  ]);
  assert.ok(sumReal && !sumReal.degraded, 'review summary 应返回结果');
  assert.deepStrictEqual(sumReal, sumNull, 'review summary 闲家带真实 bottomCards 与 null 结果必须完全一致');

  // 2.5 bot.js 过期回包防串台校验
  const staleExpected = { expectedGameId: 'g1', expectedTurnSeq: 3, expectedSeat: 1, room: { gameId: 'g1', turnSeq: 4, gameState: { phase: 'playing', currentTurn: 1 } } };
  assert.strictEqual(bot.isResultStale(staleExpected, {}), true, 'turnSeq 变化应判定过期');
  const freshExpected = { expectedGameId: 'g1', expectedTurnSeq: 3, expectedSeat: 1, room: { gameId: 'g1', turnSeq: 3, gameState: { phase: 'playing', currentTurn: 1 } } };
  assert.strictEqual(bot.isResultStale(freshExpected, {}), false, '局次/回合/座位一致不应过期');
});

// ==================== 3. 复盘标签 + summary Top5/计数 ====================
function buildScenarioSnapshots() {
  // 场景 A：同点浪大牌（A 跟 A）
  const A = leaderStateFromDeck(
    [
      [{ suit: 'spade', value: 'A' }, { suit: 'spade', value: '4' }, { suit: 'club', value: '7' }, { suit: 'diamond', value: '8' }],
      [{ suit: 'spade', value: 'A' }],
      [{ suit: 'spade', value: 'K' }],
      [{ suit: 'spade', value: '9' }]
    ],
    null,
    []
  );
  const replayA = makeReplay({
    bankerSeat: 2,
    trumpSuit: 'heart',
    trumpRank: '3',
    initialHands: A.hands,
    bottomCards: A.bottom,
    tricks: [
      {
        index: 0,
        leader: 1,
        plays: [
          { seat: 1, cards: [{ suit: 'spade', value: 'A' }] },
          { seat: 2, cards: [{ suit: 'spade', value: 'K' }] },
          { seat: 3, cards: [{ suit: 'spade', value: '9' }] },
          { seat: 0, cards: [{ suit: 'spade', value: 'A' }] }
        ],
        winner: 1,
        trickPoints: 10,
        idleScoreAfter: 0
      }
    ]
  });

  // 场景 B：漏主毙掩护跑分
  const B = leaderStateFromDeck(
    [
      [{ suit: 'heart', value: '10' }, { suit: 'heart', value: '9' }, { suit: 'spade', value: 'A' }],
      [{ suit: 'spade', value: '4' }, { suit: 'spade', value: '5' }, { suit: 'spade', value: '6' }, { suit: 'spade', value: '7' }, { suit: 'club', value: '4' }, { suit: 'club', value: '6' }],
      [{ suit: 'heart', value: '8' }, { suit: 'club', value: '9' }],
      [{ suit: 'heart', value: 'A' }, { suit: 'club', value: '8' }]
    ],
    null,
    [{ suit: 'diamond', value: '3' }, { suit: 'diamond', value: '4' }, { suit: 'diamond', value: '5' }, { suit: 'diamond', value: '6' }, { suit: 'diamond', value: '7' }, { suit: 'diamond', value: '8' }]
  );
  const replayB = makeReplay({
    bankerSeat: 2,
    trumpSuit: 'spade',
    trumpRank: '3',
    initialHands: B.hands,
    bottomCards: B.bottom,
    tricks: [
      { index: 0, leader: 0, plays: [{ seat: 0, cards: [{ suit: 'heart', value: '9' }] }, { seat: 1, cards: [{ suit: 'club', value: '6' }] }, { seat: 2, cards: [{ suit: 'heart', value: '8' }] }, { seat: 3, cards: [{ suit: 'club', value: '8' }] }], winner: 1, trickPoints: 0, idleScoreAfter: 0 },
      { index: 1, leader: 0, plays: [{ seat: 0, cards: [{ suit: 'heart', value: '10' }] }, { seat: 1, cards: [{ suit: 'club', value: '4' }] }], winner: 0, trickPoints: 10, idleScoreAfter: 0 }
    ]
  });

  // 场景 C：残局保底失误（提前交出唯一绝对顶张主 BJ）
  const C = leaderStateFromDeck(
    [
      [{ suit: 'joker', value: 'BJ' }, { suit: 'club', value: '4' }, { suit: 'diamond', value: '6' }, { suit: 'heart', value: '7' }, { suit: 'club', value: '8' }],
      [{ suit: 'club', value: '9' }, { suit: 'diamond', value: '9' }],
      [{ suit: 'heart', value: '9' }, { suit: 'spade', value: '9' }],
      [{ suit: 'heart', value: '10' }, { suit: 'diamond', value: '10' }]
    ],
    null,
    [{ suit: 'spade', value: '4' }, { suit: 'spade', value: '5' }, { suit: 'spade', value: '6' }, { suit: 'spade', value: '7' }, { suit: 'spade', value: '8' }, { suit: 'spade', value: '10' }]
  );
  const replayC = makeReplay({
    bankerSeat: 0,
    trumpSuit: 'spade',
    trumpRank: '3',
    initialHands: C.hands,
    bottomCards: C.bottom,
    tricks: [
      { index: 0, leader: 0, plays: [{ seat: 0, cards: [{ suit: 'joker', value: 'BJ' }] }], winner: 0, trickPoints: 0, idleScoreAfter: 0 }
    ]
  });

  return { replayA, replayB, replayC };
}

// 环境确定性整局快照（用于 summary Top5/计数断言）
function buildFullGameReplay() {
  let rng = 123456789;
  const rnd = () => { rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0; return rng / 4294967296; };
  let state = env.reset(20261224);
  const initialHands = SEAT.map((p) => state.hands[p].map((c) => ({ ...c })));
  const bottomCards = state.bottomCards.map((c) => ({ ...c }));
  const tricks = [];
  let cur = [];
  while (state.phase === 'playing') {
    const pos = state.currentTurnPos;
    const actions = env.getLegalActions(state, pos);
    const act = actions[Math.floor(rnd() * actions.length)];
    cur.push({ seat: SEAT.indexOf(pos), cards: act.cards.map((c) => ({ ...c })) });
    const before = state;
    state = env.step(state, pos, act);
    if (state.trickIndex > before.trickIndex || state.phase === 'terminal') {
      tricks.push({
        index: tricks.length,
        leader: cur[0].seat,
        plays: cur,
        winner: SEAT.indexOf(state.lastWinnerPos),
        trickPoints: 0,
        idleScoreAfter: state.idleScore
      });
      cur = [];
    }
  }
  return {
    replayData: {
      version: 1,
      players: SEAT.map((p, s) => ({ seat: s, name: p, isBot: false })),
      bankerSeat: 0,
      trumpSuit: state.trumpSuit,
      trumpRank: state.currentLevel,
      bottomCards,
      initialHands,
      tricks,
      settlement: { idleScore: state.finalIdleScore, bottomPoints: 0, bottomMult: 1, bankerWin: true, levelDelta: 1 }
    }
  };
}

test('test_huolong_replay_and_review_tags', async () => {
  const { replayA, replayB, replayC } = buildScenarioSnapshots();

  const stepA = aiReview.analyzeStep({ replayData: replayA, seat: 0, trickIndex: 0, playIndex: 3 });
  assert.strictEqual(stepA.tag, '同点先出为大，浪费顶张大牌', `场景A 标签应为同点浪大牌，实际 ${stepA.tag}`);
  assert.ok(stepA.delta > 0, `场景A delta 应>0，实际 ${stepA.delta}`);
  assert.strictEqual(stepA.grade, gradeOf(stepA.delta), '场景A grade 与 delta 分档一致');
  assert.notStrictEqual(stepA.grade, 'good', '场景A 不应判 good');

  const stepB = aiReview.analyzeStep({ replayData: replayB, seat: 1, trickIndex: 1, playIndex: 1 });
  assert.strictEqual(stepB.tag, '对家该门断门，宜用小主毙掉让对家跑分', `场景B 标签应为漏主毙掩护跑分，实际 ${stepB.tag}`);
  assert.ok(stepB.delta > 0, `场景B delta 应>0，实际 ${stepB.delta}`);
  assert.strictEqual(stepB.grade, gradeOf(stepB.delta), '场景B grade 与 delta 分档一致');
  assert.notStrictEqual(stepB.grade, 'good', '场景B 不应判 good');

  const stepC = aiReview.analyzeStep({ replayData: replayC, seat: 0, trickIndex: 0, playIndex: 0 });
  assert.strictEqual(stepC.tag, '残局提前交出唯一顶张主，影响最后一手保底', `场景C 标签应为保底失误，实际 ${stepC.tag}`);
  assert.ok(stepC.delta > 0, `场景C delta 应>0，实际 ${stepC.delta}`);
  assert.strictEqual(stepC.grade, gradeOf(stepC.delta), '场景C grade 与 delta 分档一致');
  assert.notStrictEqual(stepC.grade, 'good', '场景C 不应判 good');

  // analyzeSummary：keyMoments 按 delta 降序 Top5、blunders/mistakes 计数正确
  const { replayData } = buildFullGameReplay();
  const seat = 0;
  const allMoves = [];
  for (let ti = 0; ti < replayData.tricks.length; ti++) {
    const plays = replayData.tricks[ti].plays || [];
    for (let pi = 0; pi < plays.length; pi++) {
      if (plays[pi].seat !== seat) continue;
      const s = aiReview.analyzeStep({ replayData, seat, trickIndex: ti, playIndex: pi });
      allMoves.push({ trickIndex: ti, playIndex: pi, delta: s.delta, grade: s.grade });
    }
  }
  const expectedBlunders = allMoves.filter((m) => m.grade === 'blunder').length;
  const expectedMistakes = allMoves.filter((m) => m.grade === 'mistake').length;
  const expectedTop = allMoves.filter((m) => m.delta > 3).sort((a, b) => b.delta - a.delta || a.trickIndex - b.trickIndex || a.playIndex - b.playIndex).slice(0, 5);
  const summary = aiReview.analyzeSummary({ replayData, seat });
  assert.strictEqual(summary.seat, seat);
  assert.strictEqual(summary.totalMoves, allMoves.length, 'summary.totalMoves 应等于该座位全部出牌手数');
  assert.strictEqual(summary.blunders, expectedBlunders, `summary.blunders 应为 ${expectedBlunders}，实际 ${summary.blunders}`);
  assert.strictEqual(summary.mistakes, expectedMistakes, `summary.mistakes 应为 ${expectedMistakes}，实际 ${summary.mistakes}`);
  assert.ok(summary.keyMoments.length <= 5, 'keyMoments 最多 5 条');
  assert.strictEqual(summary.keyMoments.length, expectedTop.length, 'keyMoments 条数应等于非 good 关键手 Top5 上限');
  for (let i = 1; i < summary.keyMoments.length; i++) {
    assert.ok(summary.keyMoments[i - 1].delta >= summary.keyMoments[i].delta, 'keyMoments 必须按 delta 降序');
  }
  assert.deepStrictEqual(
    summary.keyMoments.map((m) => [m.trickIndex, m.playIndex, m.delta, m.grade]),
    expectedTop.map((m) => [m.trickIndex, m.playIndex, m.delta, m.grade]),
    'keyMoments 应与全量逐手扫描的 delta 降序 Top5 完全一致'
  );
  console.log(`    [metric] tags=A/B/C 命中; summary totalMoves=${summary.totalMoves} blunders=${summary.blunders} mistakes=${summary.mistakes} keyMoments=${summary.keyMoments.map((m) => m.delta).join(',')}`);
});

async function runStandalone() {
  const t0 = Date.now();
  let passed = 0;
  let failed = 0;
  try {
    for (const t of tests) {
      try {
        await t.fn();
        passed++;
        console.log(`  [PASS] ${t.name}`);
      } catch (err) {
        failed++;
        console.error(`  [FAIL] ${t.name}\n${err && err.stack ? err.stack : err}`);
      }
    }
  } finally {
    try { await pool.shutdownPool(); } catch (_e) { /* ignore */ }
  }
  console.log(`\nai-worker-pool.test.js 完成: 通过 ${passed}/${passed + failed}，耗时 ${Date.now() - t0}ms`);
  if (failed > 0) process.exitCode = 1;
}

if (require.main === module) {
  runStandalone().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  });
}

let _cachedRun = null;
function run(testRegister) {
  const file = __filename;
  const exec = () => {
    if (_cachedRun) return _cachedRun;
    _cachedRun = cp.spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 60000 });
    return _cachedRun;
  };
  if (typeof testRegister === 'function') {
    testRegister('ai-worker-pool: 16桌并发不降级 + 事件循环卡顿<25ms', () => {
      const res = exec();
      assert.strictEqual(res.status, 0, `独立运行失败（status=${res.status}）\n${res.stdout || ''}\n${res.stderr || ''}`);
    });
    testRegister('ai-worker-pool: 闲家隔离（含 review 与 belief.bottomCards 脱敏）+ 过期防串台', () => {
      const res = exec();
      assert.strictEqual(res.status, 0, `独立运行失败（status=${res.status}）\n${res.stdout || ''}\n${res.stderr || ''}`);
    });
    testRegister('ai-worker-pool: 复盘标签三场景 + summary keyMoments Top5/计数', () => {
      const res = exec();
      assert.strictEqual(res.status, 0, `独立运行失败（status=${res.status}）\n${res.stdout || ''}\n${res.stderr || ''}`);
    });
    testRegister('test_turn_flow_split_and_stale_guard', () => {
      const fs = require('fs');
      const tfPath = require.resolve('../../../games/huolong/turn-flow');
      const tfSrc = fs.readFileSync(tfPath, 'utf8');
      const tfCode = tfSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
      assert.ok(!/require\(['"]\.\/index(?:\.js)?['"]\)/.test(tfCode), 'turn-flow.js 严禁反向 require("./index")');
      const { createTurnFlow } = require('../../../games/huolong/turn-flow');
      assert.strictEqual(typeof createTurnFlow, 'function', '应导出 createTurnFlow 工厂函数');
      const tf = createTurnFlow({
        rooms: {},
        GAME: 'huolong',
        userStore: {},
        antiCheat: null,
        replayStore: null,
        sendTo() {},
        broadcastToRoom() {},
        broadcastRoomList() {},
        mapPlayersForClient: () => [],
        getEffectiveDealWeight: () => 1,
        bottomCardsClientPayload: () => ({ bottomVisible: false, peekBottomCards: [] }),
        getTeamOfPlayer: () => 0,
        getNextPlayerBySeat: (_r, i) => (i + 1) % 4,
        isMainCard: () => false,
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
        SUIT_NAMES: {},
        SUITS: [],
        monitorEventLoopDelay: () => ({ enable() {}, reset() {}, percentile() { return 0; } }),
        QUICK_CHAT_PHRASES: []
      });
      assert.strictEqual(typeof tf.startGame, 'function');
      assert.strictEqual(typeof tf.executeAutoPlay, 'function');
      assert.strictEqual(typeof tf.handlePlayCards, 'function');
      assert.strictEqual(typeof tf.clearPlayTurnTimer, 'function');
    });
  }
}

module.exports = { run };
