/**
 * 棋类引擎解析、超时、并发排队与异步竞态测试（Stage 99）
 */
'use strict';
const assert = require('assert');
const { EventEmitter } = require('events');
const WebSocket = require('ws');
const { createBoardTestEnv } = require('./board-test-helpers');

async function run(ctx) {
  const {
    test, runAsyncTest, attachMockedGame, startTwoPlayerGame, startHumanVsBotGame,
    cleanupGame, waitFor, cleanup, xiangqi
  } = createBoardTestEnv(ctx);
  void test; void runAsyncTest; void attachMockedGame; void startTwoPlayerGame; void waitFor; void xiangqi;
  try {
  await runAsyncTest('五子棋机器人异步思考期间清空 gameState 不抛异常、不产生未处理拒绝', async () => {
    const gomokuIndexPath = require.resolve('../../../games/gomoku/index.js');
    try {
    const rapfiModulePath = require.resolve('../../../engines/rapfi');
    const realRapfi = require(rapfiModulePath);
    const realRapfiCache = require.cache[rapfiModulePath];
    const realGomokuCache = require.cache[gomokuIndexPath];
    let findBestMoveCalls = 0;

    require.cache[rapfiModulePath] = {
      id: rapfiModulePath,
      filename: rapfiModulePath,
      loaded: true,
      exports: {
        ...realRapfi,
        getStatus: () => ({ ok: false, reason: 'mock' }),
        findBestMove: () => {
          findBestMoveCalls++;
          return new Promise(r => setTimeout(() => r({ row: 7, col: 8 }), 120));
        }
      }
    };
    delete require.cache[gomokuIndexPath];
    let attachFn;
    try {
      attachFn = require(gomokuIndexPath).attach;
    } finally {
      if (realGomokuCache) require.cache[gomokuIndexPath] = realGomokuCache;
      else delete require.cache[gomokuIndexPath];
    }

    const fakeApp = { use() {}, get() {}, post() {} };
    const fakeAuth = {
      requireWsSession: () => ({ username: 'tester' }),
      getSession: () => ({ username: 'tester' }),
      validateRoomAccess: () => true,
      touchWsSession: () => {}
    };
    const fakeUsers = {
      userIsVip: () => true,
      adjustUserScore: () => {},
      recordMatch: () => 1
    };
    const game = attachFn(fakeApp, null, { auth: fakeAuth, users: fakeUsers, security: null });
    const room = game.rooms[1];
    const ws = new EventEmitter();
    Object.assign(ws, {
      readyState: WebSocket.OPEN,
      send() {},
      ping() {},
      terminate() {},
      roomId: null,
      playerId: null,
      playerName: null,
      currentPage: 'room'
    });

    let unhandled = null;
    const onUnhandled = (reason) => { unhandled = reason; };
    process.on('unhandledRejection', onUnhandled);

    try {
      game.wss.emit('connection', ws, {});
      ws.emit('message', JSON.stringify({ type: 'joinRoom', roomId: 1, position: 'black', playerId: 'p_test_1' }));
      ws.emit('message', JSON.stringify({ type: 'ready' }));
      ws.emit('message', JSON.stringify({ type: 'addBotToSeat', position: 'white' }));
      await waitFor(() => room.status === 'playing' && room.gameState && room.players.length === 2, 4000, '人机开局');
      ws.emit('message', JSON.stringify({ type: 'placeStone', row: 7, col: 7 }));
      await waitFor(() => findBestMoveCalls === 1, 2000, '机器人开始思考');
      room.gameState = null;
      room.status = 'waiting';
      await new Promise(r => setTimeout(r, 260));
      assert.strictEqual(unhandled, null, `不应产生未处理 Promise 拒绝: ${unhandled && unhandled.message}`);
      assert.strictEqual(room.gameState, null, '思考期间清空 gameState 后不应被重新写入');
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
      if (realRapfiCache) require.cache[rapfiModulePath] = realRapfiCache;
      try { game.wss.close(); } catch (_) {}
    }
    
    console.log('  [PASS] 五子棋机器人异步思考期间清空 gameState 不抛异常、不产生未处理拒绝');
  } catch (err) {
    console.error('  [FAIL] 五子棋机器人异步竞态测试:', err && err.message ? err.message : err);
    process.exitCode = 1;
  }

  });
  await runAsyncTest('无引擎不造假：三款开局/落子后 lastEval 为 null 且 AI 提示 evalWinrate 为 null', async () => {
    const noEngine = () => ({
      getStatus: () => ({ ok: false, reason: 'mock' }),
      isReady: () => false,
      getAvailableModels: () => [],
      getCurrentModel: () => null,
      setCurrentModel: () => false,
      getConfig: () => ({}),
      updateConfig: () => false,
      findBestMove: () => Promise.resolve(null)
    });

    {
      const attach = attachMockedGame('../../../games/gomoku/index.js', '../../../engines/rapfi', noEngine());
      const { game, room, ws1, ws2 } = await startTwoPlayerGame(attach, ['black', 'white'], 'gomoku-noengine');
      try {
        const started = ws1.sent.find(m => m.type === 'gameStarted');
        assert.ok(started && started.gameState.lastEval === null, '五子棋开局 lastEval 应为 null');
        ws1.emit('message', JSON.stringify({ type: 'placeStone', row: 7, col: 7 }));
        await waitFor(() => room.gameState && room.gameState.moveHistory.length === 1, 1500, '五子棋落子');
        const placed = ws1.sent.filter(m => m.type === 'stonePlaced').pop();
        assert.ok(placed && placed.gameState.lastEval === null, '五子棋落子后 lastEval 应为 null');
        ws2.emit('message', JSON.stringify({ type: 'requestAiHint' }));
        await waitFor(() => ws2.sent.some(m => m.type === 'aiHint' || m.type === 'error'), 2500, '五子棋 AI 提示');
        const hint = ws2.sent.find(m => m.type === 'aiHint');
        assert.ok(hint, '五子棋提示应返回 aiHint');
        assert.strictEqual(hint.evalWinrate, null, '五子棋无引擎提示 evalWinrate 应为 null');
        assert.strictEqual(room.gameState.lastEval, null, '五子棋提示后 lastEval 仍应为 null');
      } finally {
        cleanupGame(game, room);
      }
    }

    {
      const attach = attachMockedGame('../../../games/xiangqi/index.js', '../../../engines/pikafish', noEngine());
      const { game, room, ws1, ws2 } = await startTwoPlayerGame(attach, ['red', 'black'], 'xiangqi-noengine');
      try {
        const started = ws1.sent.find(m => m.type === 'gameStarted');
        assert.ok(started && started.gameState.lastEval === null, '象棋开局 lastEval 应为 null');
        const legal = xiangqi.getLegalMoves(room.gameState.board, 1)[0];
        assert.ok(legal, '象棋初始应有合法走法');
        ws1.emit('message', JSON.stringify({
          type: 'makeMove',
          fromRow: legal.fromRow,
          fromCol: legal.fromCol,
          toRow: legal.toRow,
          toCol: legal.toCol
        }));
        await waitFor(() => room.gameState && room.gameState.moveHistory.length === 1, 1500, '象棋走子');
        const moved = ws1.sent.filter(m => m.type === 'moveMade').pop();
        assert.ok(moved && moved.gameState.lastEval === null, '象棋走子后 lastEval 应为 null');
        ws2.emit('message', JSON.stringify({ type: 'requestHint' }));
        await waitFor(() => ws2.sent.some(m => m.type === 'hint' || m.type === 'error'), 3000, '象棋 AI 提示');
        const hint = ws2.sent.find(m => m.type === 'hint');
        assert.ok(hint, '象棋提示应返回 hint');
        assert.strictEqual(hint.evalWinrate, null, '象棋无引擎提示 evalWinrate 应为 null');
        assert.strictEqual(room.gameState.lastEval, null, '象棋提示后 lastEval 仍应为 null');
      } finally {
        cleanupGame(game, room);
      }
    }

    {
      const attach = attachMockedGame('../../../games/go/index.js', '../../../engines/katago', noEngine());
      const { game, room, ws1, ws2 } = await startTwoPlayerGame(attach, ['black', 'white'], 'go-noengine');
      try {
        const started = ws1.sent.find(m => m.type === 'gameStarted');
        assert.ok(started && started.gameState.lastEval === null, '围棋开局 lastEval 应为 null');
        ws1.emit('message', JSON.stringify({ type: 'placeStone', row: 3, col: 3 }));
        await waitFor(() => room.gameState && room.gameState.moveHistory.length === 1, 1500, '围棋落子');
        const placed = ws1.sent.filter(m => m.type === 'stonePlaced').pop();
        assert.ok(placed && placed.gameState.lastEval === null, '围棋落子后 lastEval 应为 null');
        ws2.emit('message', JSON.stringify({ type: 'requestAiHint' }));
        await waitFor(() => ws2.sent.some(m => m.type === 'aiHint' || m.type === 'error'), 3000, '围棋 AI 提示');
        const hint = ws2.sent.find(m => m.type === 'aiHint');
        assert.ok(hint, '围棋提示应返回 aiHint');
        assert.strictEqual(hint.evalWinrate, null, '围棋无引擎提示 evalWinrate 应为 null');
        assert.strictEqual(room.gameState.lastEval, null, '围棋提示后 lastEval 仍应为 null');
      } finally {
        cleanupGame(game, room);
      }
    }
  });

  await runAsyncTest('陈旧提示丢弃：五子棋请求提示后抢先落子，延迟引擎返回不推送 aiHint 且不覆盖 lastEval', async () => {
    let resolveEngine;
    let engineCalled = 0;
    const delayedEngine = new Promise(resolve => { resolveEngine = resolve; });
    const rapfiMock = {
      getStatus: () => ({ ok: true, path: 'mock-rapfi' }),
      getConfig: () => ({}),
      updateConfig: () => false,
      findBestMove: () => {
        engineCalled++;
        return delayedEngine;
      }
    };
    const attach = attachMockedGame('../../../games/gomoku/index.js', '../../../engines/rapfi', rapfiMock);
    const { game, room, ws1 } = await startTwoPlayerGame(attach, ['black', 'white'], 'gomoku-stale');
    try {
      ws1.emit('message', JSON.stringify({ type: 'requestAiHint' }));
      await waitFor(() => engineCalled === 1, 1500, '五子棋延迟引擎被调用');
      ws1.emit('message', JSON.stringify({ type: 'placeStone', row: 7, col: 7 }));
      await waitFor(() => room.gameState && room.gameState.moveHistory.length === 1, 1500, '五子棋抢先落子');
      const sentBeforeResponse = ws1.sent.length;
      resolveEngine({ row: 0, col: 0, winratePct: 88 });
      await waitFor(() => !room.players[0]._hintInFlight, 1500, '陈旧提示处理完成');
      await new Promise(r => setTimeout(r, 60));
      assert.strictEqual(
        ws1.sent.slice(sentBeforeResponse).filter(m => m.type === 'aiHint').length,
        0,
        '陈旧提示返回后不得再推送 aiHint'
      );
      assert.strictEqual(ws1.sent.filter(m => m.type === 'aiHint').length, 0, 'ws1 不应收到任何 aiHint');
      assert.strictEqual(room.gameState.lastEval, null, '陈旧引擎评分不得覆盖新局面的 lastEval');
      assert.strictEqual(room.gameState.moveHistory.length, 1, '局面应保持在玩家落子后');
    } finally {
      cleanupGame(game, room);
    }
  });

  await runAsyncTest('KataGo 并发排队：同一 worker 连续两次 bestMove 各自收到正确响应且不互相覆盖回调', async () => {
    const katagoEngine = require('../../../engines/katago');
    assert.strictEqual(typeof katagoEngine.KataGoProcess, 'function', '应导出 KataGoProcess 以便单测 worker');
    const worker = Object.create(katagoEngine.KataGoProcess.prototype);
    worker._boot = Promise.resolve();
    worker.ready = true;
    worker._waiting = null;
    worker._lastWinratePct = null;
    worker._queue = undefined;
    worker._cmdSeq = 0;
    const sentCmds = [];
    worker.send = (cmd) => { sentCmds.push(cmd); };
    const emptyBoard = Array.from({ length: 19 }, () => Array(19).fill(0));
    const p1 = worker.bestMove(emptyBoard, 1, []);
    const p2 = worker.bestMove(emptyBoard, 2, []);
    await new Promise(r => setImmediate(r));
    assert.strictEqual(
      sentCmds.filter(c => c.includes(' genmove ')).length,
      1,
      '第一次请求未返回前第二次 genmove 必须排队'
    );
    assert.strictEqual(typeof worker._waiting, 'function', '第一次请求应注册等待回调');
    worker._handleLine('winrate 60%');
    worker._handleLine('=1 D4');
    const r1 = await p1;
    assert.deepStrictEqual(r1, { row: 15, col: 3, score: null, winratePct: 60 }, '第一次应收到 D4 与 60% 胜率');
    await new Promise(r => setImmediate(r));
    assert.strictEqual(
      sentCmds.filter(c => c.includes(' genmove ')).length,
      2,
      '第一次完成后第二次 genmove 才发送'
    );
    assert.strictEqual(typeof worker._waiting, 'function', '第二次请求应注册新的等待回调');
    worker._handleLine('=2 Q16');
    const r2 = await p2;
    assert.deepStrictEqual(r2, { row: 3, col: 15, score: null, winratePct: null }, '第二次应收到 Q16 且不被第一次胜率污染');
    assert.notDeepStrictEqual(r1, r2, '两次响应必须各自独立');
  });

  await runAsyncTest('机器人引擎胜率保留：三款机器人落子广播 lastEval 且 moveCount 为新 len，人类下一手后清空', async () => {
    {
      const attach = attachMockedGame('../../../games/gomoku/index.js', '../../../engines/rapfi', {
        getStatus: () => ({ ok: true, path: 'mock-rapfi' }),
        getConfig: () => ({}),
        updateConfig: () => false,
        findBestMove: () => Promise.resolve({ row: 7, col: 8, winratePct: 80 })
      });
      const { game, room, ws } = await startHumanVsBotGame(attach, 'black', 'white', 'gomoku-boteval');
      try {
        ws.emit('message', JSON.stringify({ type: 'placeStone', row: 7, col: 7 }));
        await waitFor(
          () => room.gameState && room.gameState.moveHistory.length === 2 && room.gameState.currentColor === 1,
          3000,
          '五子棋机器人落子'
        );
        const botMsg = ws.sent.filter(m => m.type === 'stonePlaced' && m.gameState.moveHistory.length === 2).pop();
        assert.ok(botMsg, '五子棋机器人落子应广播 stonePlaced');
        assert.deepStrictEqual(
          botMsg.gameState.lastEval,
          { firstSideWinrate: 20, moveCount: 2 },
          '五子棋机器人落子应保留引擎胜率且 moveCount===新 len'
        );
        const beforeHuman = ws.sent.length;
        ws.emit('message', JSON.stringify({ type: 'placeStone', row: 0, col: 0 }));
        const humanMsg = ws.sent.slice(beforeHuman).filter(m => m.type === 'stonePlaced')[0];
        assert.ok(humanMsg, '五子棋人类下一手应广播 stonePlaced');
        assert.strictEqual(humanMsg.gameState.lastEval, null, '五子棋人类下一手后 lastEval 应清空');
        assert.strictEqual(room.gameState.lastEval, null, '五子棋局面 lastEval 应为 null');
      } finally {
        room.status = 'waiting';
        cleanupGame(game, room);
      }
    }

    {
      const attach = attachMockedGame('../../../games/go/index.js', '../../../engines/katago', {
        getStatus: () => ({ ok: true, path: 'mock-katago' }),
        isReady: () => true,
        getAvailableModels: () => [],
        getCurrentModel: () => null,
        setCurrentModel: () => false,
        getConfig: () => ({}),
        updateConfig: () => false,
        findBestMove: () => Promise.resolve({ row: 3, col: 4, score: null, winratePct: 70 })
      });
      const { game, room, ws } = await startHumanVsBotGame(attach, 'black', 'white', 'go-boteval');
      try {
        ws.emit('message', JSON.stringify({ type: 'placeStone', row: 3, col: 3 }));
        await waitFor(
          () => room.gameState && room.gameState.moveHistory.length === 2 && room.gameState.currentColor === 1,
          3000,
          '围棋机器人落子'
        );
        const botMsg = ws.sent.filter(
          m => m.type === 'stonePlaced' && !m.pass && m.gameState.moveHistory.length === 2
        ).pop();
        assert.ok(botMsg, '围棋机器人落子应广播 stonePlaced');
        assert.deepStrictEqual(
          botMsg.gameState.lastEval,
          { firstSideWinrate: 30, moveCount: 2 },
          '围棋机器人落子应保留引擎胜率且 moveCount===新 len'
        );
        const beforeHuman = ws.sent.length;
        ws.emit('message', JSON.stringify({ type: 'placeStone', row: 3, col: 5 }));
        const humanMsg = ws.sent.slice(beforeHuman).filter(m => m.type === 'stonePlaced')[0];
        assert.ok(humanMsg, '围棋人类下一手应广播 stonePlaced');
        assert.strictEqual(humanMsg.gameState.lastEval, null, '围棋人类下一手后 lastEval 应清空');
        assert.strictEqual(room.gameState.lastEval, null, '围棋局面 lastEval 应为 null');
      } finally {
        room.status = 'waiting';
        cleanupGame(game, room);
      }
    }

    {
      const attach = attachMockedGame('../../../games/xiangqi/index.js', '../../../engines/pikafish', {
        getStatus: () => ({ ok: true, path: 'mock-pikafish' }),
        getConfig: () => ({}),
        updateConfig: () => false,
        findBestMove: (board, color) => {
          const legal = xiangqi.getLegalMoves(board, color)[0];
          return Promise.resolve(legal ? { ...legal, winratePct: 60 } : null);
        }
      });
      const { game, room, ws } = await startHumanVsBotGame(attach, 'red', 'black', 'xiangqi-boteval');
      try {
        const firstRed = xiangqi.getLegalMoves(room.gameState.board, 1)[0];
        assert.ok(firstRed, '象棋红方应有合法走法');
        ws.emit('message', JSON.stringify({ type: 'makeMove', ...firstRed }));
        await waitFor(
          () => room.gameState && room.gameState.moveHistory.length === 2 && room.gameState.currentColor === 1,
          3000,
          '象棋机器人走子'
        );
        const botMsg = ws.sent.filter(m => m.type === 'moveMade' && m.gameState.moveHistory.length === 2).pop();
        assert.ok(botMsg, '象棋机器人走子应广播 moveMade');
        assert.deepStrictEqual(
          botMsg.gameState.lastEval,
          { firstSideWinrate: 40, moveCount: 2 },
          '象棋机器人走子应保留引擎胜率且 moveCount===新 len'
        );
        const nextRed = xiangqi.getLegalMoves(room.gameState.board, 1)[0];
        assert.ok(nextRed, '象棋红方下一手应有合法走法');
        const beforeHuman = ws.sent.length;
        ws.emit('message', JSON.stringify({ type: 'makeMove', ...nextRed }));
        const humanMsg = ws.sent.slice(beforeHuman).filter(m => m.type === 'moveMade')[0];
        assert.ok(humanMsg, '象棋人类下一手应广播 moveMade');
        assert.strictEqual(humanMsg.gameState.lastEval, null, '象棋人类下一手后 lastEval 应清空');
        assert.strictEqual(room.gameState.lastEval, null, '象棋局面 lastEval 应为 null');
      } finally {
        room.status = 'waiting';
        cleanupGame(game, room);
      }
    }
  });

  await runAsyncTest('KataGo 空 = 响应超时：返回 null 且排队第二次请求正常完成', async () => {
    const katagoEngine = require('../../../engines/katago');
    const originalTimeoutSec = katagoEngine.getConfig().timeoutSec;
    katagoEngine.updateConfig({ timeoutSec: 1 });
    try {
      const worker = Object.create(katagoEngine.KataGoProcess.prototype);
      worker._boot = Promise.resolve();
      worker.ready = true;
      worker._waiting = null;
      worker._lastWinratePct = null;
      worker._queue = undefined;
      worker._cmdSeq = 0;
      const sentCmds = [];
      worker.send = (cmd) => { sentCmds.push(cmd); };
      const emptyBoard = Array.from({ length: 19 }, () => Array(19).fill(0));
      const p1 = worker.bestMove(emptyBoard, 1, []);
      const p2 = worker.bestMove(emptyBoard, 2, []);
      await new Promise(r => setImmediate(r));
      assert.strictEqual(sentCmds.filter(c => c.includes(' genmove ')).length, 1, '第一次 genmove 应已发送');
      worker._handleLine('=1 ');
      let guardTimer;
      let r1;
      try {
        r1 = await Promise.race([
          p1,
          new Promise((_, rej) => {
            guardTimer = setTimeout(() => rej(new Error('空 = 响应后超时未返回，队列卡死')), 3000);
          })
        ]);
      } finally {
        clearTimeout(guardTimer);
      }
      assert.strictEqual(r1, null, '空 = 后超时应返回 null');
      await new Promise(r => setImmediate(r));
      assert.strictEqual(
        sentCmds.filter(c => c.includes(' genmove ')).length,
        2,
        '第一次超时结束后第二次 genmove 应发送'
      );
      assert.strictEqual(typeof worker._waiting, 'function', '第二次请求应注册新的等待回调');
      worker._handleLine('=2 Q16');
      const r2 = await p2;
      assert.deepStrictEqual(r2, { row: 3, col: 15, score: null, winratePct: null }, '排队的第二次请求应正常收到 Q16');
      assert.strictEqual(worker._waiting, null, '结束后 _waiting 应恢复为 null');
    } finally {
      katagoEngine.updateConfig({ timeoutSec: originalTimeoutSec });
    }
  });

  await runAsyncTest('KataGo 坐标与 pass 边界：非法坐标返回 null、R16 合法、越界 coordToGtp 返回 pass', async () => {
    const katagoEngine = require('../../../engines/katago');
    assert.strictEqual(typeof katagoEngine.gtpToCoord, 'function', '应导出 gtpToCoord');
    assert.strictEqual(typeof katagoEngine.coordToGtp, 'function', '应导出 coordToGtp');
    assert.strictEqual(katagoEngine.gtpToCoord('?NaN'), null, '?NaN 必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord('I10'), null, '跳过 I 列，I10 必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord('A20'), null, 'A20 越界必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord('pass'), null, 'pass 必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord('PASS'), null, '大写 PASS 必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord('resign'), null, 'resign 必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord(''), null, '空字符串必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord('A0'), null, 'A0 非法行号必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord('U1'), null, 'U 列越界必须返回 null');
    const r16 = katagoEngine.gtpToCoord('R16');
    assert.ok(r16 && Number.isInteger(r16.row) && Number.isInteger(r16.col), 'R16 应返回合法 {row,col}');
    assert.deepStrictEqual(r16, { row: 3, col: 16 }, 'R16 应换算为 {row:3,col:16}');
    assert.strictEqual(katagoEngine.coordToGtp(r16.row, r16.col), 'R16', 'coordToGtp 与 gtpToCoord 应可往返');
    assert.strictEqual(katagoEngine.coordToGtp(undefined, undefined), 'pass', 'undefined 坐标不得产出 ?NaN');
    assert.strictEqual(katagoEngine.coordToGtp(NaN, 1), 'pass', 'NaN 坐标应返回 pass');
    assert.strictEqual(katagoEngine.coordToGtp(-1, 0), 'pass', '负数行越界应返回 pass');
    assert.strictEqual(katagoEngine.coordToGtp(0, 19), 'pass', '列越界应返回 pass');
    assert.strictEqual(katagoEngine.coordToGtp(0, 8), 'J19', '第 9 列 col=8 应编码为 J 列而非非法 I');
    assert.strictEqual(katagoEngine.coordToGtp(9, 8), 'J10', '内部 (9,8) 应编码为 J10');
    assert.deepStrictEqual(katagoEngine.gtpToCoord('J10'), { row: 9, col: 8 }, 'J10 应解析为 {row:9,col:8}');
    assert.strictEqual(katagoEngine.coordToGtp(9, 7), 'H10');
    assert.strictEqual(katagoEngine.coordToGtp(9, 9), 'K10');
    let roundTripCount = 0;
    for (let row = 0; row < 19; row++) {
      for (let col = 0; col < 19; col++) {
        const gtp = katagoEngine.coordToGtp(row, col);
        assert.notStrictEqual(gtp, 'pass', `(${row},${col}) 应编码为合法 GTP 坐标`);
        assert.ok(!gtp.includes('I'), `(${row},${col}) 不得编码为非法 I 列: ${gtp}`);
        assert.deepStrictEqual(katagoEngine.gtpToCoord(gtp), { row, col }, `(${row},${col}) -> ${gtp} 往返应一致`);
        roundTripCount++;
      }
    }
    assert.strictEqual(roundTripCount, 361, '19x19 共 361 个交叉点全量往返应全部通过');
  });

  await runAsyncTest('KataGo GTP 命令 ID 防串台：残留 = / = D14 被跳过，两次 findBestMove 各自精准返回 D15 与 E15', async () => {
    const katagoEngine = require('../../../engines/katago');
    const worker = Object.create(katagoEngine.KataGoProcess.prototype);
    worker._boot = Promise.resolve();
    worker.ready = true;
    worker._waiting = null;
    worker._lastWinratePct = null;
    worker._queue = undefined;
    worker._cmdSeq = 0;
    const sentCmds = [];
    worker.send = (cmd) => { sentCmds.push(cmd); };
    const emptyBoard = Array.from({ length: 19 }, () => Array(19).fill(0));
    const history = [
      { color: 1, row: undefined, col: undefined, pass: true },
      { color: 2, row: 3, col: 3 }
    ];

    const p1 = worker.bestMove(emptyBoard, 1, history);
    const p2 = worker.bestMove(emptyBoard, 2, []);
    let p1Settled = false;
    p1.then(() => { p1Settled = true; });
    await new Promise(r => setImmediate(r));

    assert.ok(sentCmds.includes('play black pass'), '历史 pass 必须重放为 play black pass');
    assert.ok(sentCmds.includes('play white D16'), '普通历史落子应重放为合法 GTP 坐标');
    assert.ok(!sentCmds.some(c => c.includes('?NaN') || /undefined|NaN/.test(c)), '发送给 KataGo 的命令不得包含 ?NaN/undefined/NaN');
    assert.ok(sentCmds.includes('1 genmove black'), '第一次 genmove 应带递增命令 ID 1');
    assert.strictEqual(sentCmds.filter(c => c.includes(' genmove ')).length, 1, '第二次 genmove 应排队等待');

    worker._handleLine('=');
    worker._handleLine('= ');
    worker._handleLine('= D14');
    await new Promise(r => setImmediate(r));
    assert.strictEqual(p1Settled, false, '无 ID 残留回包不得提前结算第一次请求');

    worker._handleLine('=1 D15');
    const r1 = await p1;
    assert.deepStrictEqual(r1, { row: 4, col: 3, score: null, winratePct: null }, '第一次应精准返回 D15');

    await new Promise(r => setImmediate(r));
    assert.strictEqual(sentCmds.filter(c => c.includes(' genmove ')).length, 2, '第一次完成后第二次 genmove 应发送');
    assert.ok(sentCmds.includes('2 genmove white'), '第二次 genmove 应带递增命令 ID 2');
    assert.strictEqual(typeof worker._waiting, 'function', '第二次请求应注册新的等待回调');

    worker._handleLine('= D14');
    worker._handleLine('=2 E15');
    const r2 = await p2;
    assert.deepStrictEqual(r2, { row: 4, col: 4, score: null, winratePct: null }, '第二次应精准返回 E15');
    assert.notDeepStrictEqual(r1, r2, '两次响应不得串台');
    assert.strictEqual(katagoEngine.coordToGtp(r1.row, r1.col), 'D15');
    assert.strictEqual(katagoEngine.coordToGtp(r2.row, r2.col), 'E15');
    assert.strictEqual(worker._waiting, null, '结算后 _waiting 应恢复为 null');

    const replayWorker = Object.create(katagoEngine.KataGoProcess.prototype);
    replayWorker._boot = Promise.resolve();
    replayWorker.ready = true;
    replayWorker._waiting = null;
    replayWorker._lastWinratePct = null;
    replayWorker._queue = undefined;
    replayWorker._cmdSeq = 0;
    replayWorker.send = () => {};
    const p3 = replayWorker.bestMove(emptyBoard, 1, []);
    await new Promise(r => setImmediate(r));
    replayWorker._handleLine('? unknown command');
    const r3 = await p3;
    assert.strictEqual(r3, null, '历史重放阶段无 ID 的 ? 回包应显式失败返回 null 回退内置 AI');
    assert.strictEqual(replayWorker._waiting, null, '无 ID ? 失败结算后 _waiting 应恢复为 null');

  });

  } finally {
    cleanup();
  }
}

module.exports = { run };
