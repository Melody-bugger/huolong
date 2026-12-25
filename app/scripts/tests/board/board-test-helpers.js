/**
 * 棋类异步回归测试共享 helper（Stage 99 从 replay-and-hints.test.js 抽离）
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');
const xiangqi = require('../../../games/xiangqi/ai');

function createBoardTestEnv(ctx) {
  const { test, recordPass } = ctx;
  const tmpBoardChatDbDir = fs.mkdtempSync(path.join(os.tmpdir(), "huolong-board-rules-"));
  process.env.DB_FILE = path.join(tmpBoardChatDbDir, "board-rules-chat.db");
  const noop = () => {};
  void noop;
console.log('\n=== 阶段 84.1/84.2 棋类异步竞态与引擎胜率回归单元测试 ===');

const { EventEmitter } = require('events');

// async tests flattened into run(ctx)
  const waitFor = (cond, timeoutMs, label) => new Promise((res, rej) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (cond()) {
        clearInterval(timer);
        res();
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        rej(new Error(`等待超时: ${label}`));
      }
    }, 20);
  });

  const runAsyncTest = async (name, fn) => {
    try {
      await fn();
      recordPass();
      console.log(`  [PASS] ${name}`);
    } catch (e) {
      process.exitCode = 1;
      console.error(`  [FAIL] ${name}: ${e.message}`);
    }
  };

  const fakeBoardApp = { use() {}, get() {}, post() {} };
  const fakeBoardAuth = {
    requireWsSession: (w) => ({ username: (w && w._username) || 'tester' }),
    getSession: (w) => ({ username: (w && w._username) || 'tester' }),
    validateRoomAccess: () => true,
    touchWsSession: () => {}
  };
  const fakeBoardUsers = {
    userIsVip: () => true,
    adjustUserScore: () => {},
    recordMatch: () => 1
  };

  const makeBoardWs = (username, playerId) => {
    const sent = [];
    const boardWs = new EventEmitter();
    Object.assign(boardWs, {
      readyState: WebSocket.OPEN,
      _username: username,
      sent,
      send(raw) {
        try { sent.push(JSON.parse(raw)); } catch (_) { sent.push(raw); }
      },
      ping() {},
      terminate() {},
      roomId: null,
      playerId,
      playerName: null,
      currentPage: 'room'
    });
    return boardWs;
  };

  const attachMockedGame = (gameRelPath, engineRelPath, engineMock) => {
    const gamePath = require.resolve(gameRelPath);
    const enginePath = require.resolve(engineRelPath);
    const realGameCache = require.cache[gamePath];
    const realEngineCache = require.cache[enginePath];
    require.cache[enginePath] = { id: enginePath, filename: enginePath, loaded: true, exports: engineMock };
    delete require.cache[gamePath];
    try {
      return require(gamePath).attach;
    } finally {
      if (realGameCache) require.cache[gamePath] = realGameCache;
      else delete require.cache[gamePath];
      if (realEngineCache) require.cache[enginePath] = realEngineCache;
      else delete require.cache[enginePath];
    }
  };

  const cleanupGame = (attachedGame, attachedRoom) => {
    try {
      if (attachedRoom && attachedRoom._turnTimer) {
        clearTimeout(attachedRoom._turnTimer);
        attachedRoom._turnTimer = null;
      }
    } catch (_) {}
    try { attachedGame.wss.close(); } catch (_) {}
  };

  const startTwoPlayerGame = async (attach, positions, label) => {
    const attachedGame = attach(fakeBoardApp, null, { auth: fakeBoardAuth, users: fakeBoardUsers, security: null });
    const attachedRoom = attachedGame.rooms[1];
    const ws1 = makeBoardWs('测试甲', `p_${label}_a`);
    const ws2 = makeBoardWs('测试乙', `p_${label}_b`);
    try {
      attachedGame.wss.emit('connection', ws1, {});
      attachedGame.wss.emit('connection', ws2, {});
      ws1.emit('message', JSON.stringify({ type: 'joinRoom', roomId: 1, position: positions[0] }));
      ws2.emit('message', JSON.stringify({ type: 'joinRoom', roomId: 1, position: positions[1] }));
      ws1.emit('message', JSON.stringify({ type: 'ready' }));
      ws2.emit('message', JSON.stringify({ type: 'ready' }));
      await waitFor(
        () => attachedRoom.status === 'playing' && attachedRoom.gameState && attachedRoom.gameState.moveHistory.length === 0,
        3000,
        `${label} 开局`
      );
      return { game: attachedGame, room: attachedRoom, ws1, ws2 };
    } catch (e) {
      cleanupGame(attachedGame, attachedRoom);
      throw e;
    }
  };

  const startHumanVsBotGame = async (attach, humanPosition, botPosition, label) => {
    const attachedGame = attach(fakeBoardApp, null, { auth: fakeBoardAuth, users: fakeBoardUsers, security: null });
    const attachedRoom = attachedGame.rooms[1];
    const ws = makeBoardWs('测试甲', `p_${label}`);
    try {
      attachedGame.wss.emit('connection', ws, {});
      ws.emit('message', JSON.stringify({ type: 'joinRoom', roomId: 1, position: humanPosition }));
      ws.emit('message', JSON.stringify({ type: 'ready' }));
      ws.emit('message', JSON.stringify({ type: 'addBotToSeat', position: botPosition }));
      await waitFor(
        () => attachedRoom.status === 'playing' && attachedRoom.gameState && attachedRoom.players.length === 2,
        4000,
        `${label} 人机开局`
      );
      return { game: attachedGame, room: attachedRoom, ws };
    } catch (e) {
      cleanupGame(attachedGame, attachedRoom);
      throw e;
    }
  };

  const cleanup = () => {
    try { require('../../../shared').users.closeStore(); } catch (_) {}
    try { fs.rmSync(tmpBoardChatDbDir, { recursive: true, force: true }); } catch (_) {}
  };
  return {
    test, recordPass, runAsyncTest, attachMockedGame, startTwoPlayerGame,
    startHumanVsBotGame, makeBoardWs, cleanupGame, fakeBoardApp, fakeBoardAuth, fakeBoardUsers,
    waitFor, cleanup, xiangqi, assert, fs, path, tmpBoardChatDbDir
  };
}

module.exports = { createBoardTestEnv };
