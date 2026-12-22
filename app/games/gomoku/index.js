const path = require('path');
const { checkWin, findBestMove } = require('./ai');
const rapfi = require('../../engines/rapfi');
const { createLogger } = require('../../shared/logger');
const log = createLogger('gomoku');
const {
  clearDisconnectPending,
  parseTurnTimeoutEnv,
  mountBoardGameStatic,
  createBoardRoomInfra,
  requireAdminGameSession,
  recordBoardMatch
} = require('../board-common');

const BOARD_SIZE = 15;
const MAX_ROOMS = 10;
const DISCONNECT_GRACE_MS = 60000;
const FAST_DISCONNECT_GRACE_MS = 5000;
const GAME = 'gomoku';
const DEFAULT_TURN_TIMEOUT_SEC = parseTurnTimeoutEnv('GOMOKU_TURN_TIMEOUT_SEC', 45);

function toFirstSideScore(score, sideColor) {
  if (!score || typeof score !== 'object') return null;
  const value = Number(score.value);
  if (!Number.isFinite(value)) return null;
  const firstValue = sideColor === 2 ? -value : value;
  return { type: score.type, value: firstValue === 0 ? 0 : firstValue };
}

function validateGomokuAnalyzeRequest(body) {
  return rapfi.validateGomokuAnalyzeRequest(body);
}

function attach(app, server, deps) {
  const { auth, users: userStore, security } = deps;
  const antiCheat = security && security.antiCheat;
  const AI_HINT_COOLDOWN_MS = Math.max(0, Number(process.env.AI_HINT_COOLDOWN_MS) || 3000);
  const PUBLIC_DIR = path.join(__dirname, '../../public/gomoku');
  const RULES_FILE = path.join(__dirname, 'rules.md');

  mountBoardGameStatic(app, { game: GAME, auth, publicDir: PUBLIC_DIR, rulesFile: RULES_FILE });

  // Rapfi 引擎配置 API（仅管理员）
  app.post('/api/gomoku/rapfi/config', (req, res) => {
    if (!requireAdminGameSession(req, res, auth, userStore, GAME)) return;
    const { timeoutSec, poolSize } = req.body || {};
    const config = {};
    
    if (timeoutSec !== undefined) config.timeoutSec = timeoutSec;
    if (poolSize !== undefined) config.poolSize = poolSize;
    
    const success = rapfi.updateConfig(config);
    if (success) {
      console.log('[gomoku] 管理员更新 Rapfi 配置:', config);
      return res.json({ ok: true, message: '配置已更新' });
    }
    return res.json({ ok: false, message: '配置更新失败' });
  });

  app.get('/api/gomoku/rapfi/config', (req, res) => {
    if (!requireAdminGameSession(req, res, auth, userStore, GAME)) return;
    const status = rapfi.getStatus();
    res.json({
      ok: status.ok,
      config: rapfi.getConfig ? rapfi.getConfig() : null
    });
  });

  // ===================== 房间与对局 =====================
  const {
    rooms,
    playerRegistry,
    disconnectTimers,
    wss,
    sendTo,
    getRoomInfo,
    getAllRooms,
    broadcastRoomList,
    broadcastToRoom,
    handleBoardChat,
    handleSetTimeControl,
    clearRoomDisconnectTimers,
    clearTurnTimer,
    resetDrawState,
    checkReconnect,
    findOrCreateEmptyRoom,
    createBoardHandlers,
    setupWebSocket
  } = createBoardRoomInfra({
    game: GAME,
    maxRooms: MAX_ROOMS,
    userStore,
    antiCheat,
    disconnectGraceMs: DISCONNECT_GRACE_MS,
    fastDisconnectGraceMs: FAST_DISCONNECT_GRACE_MS,
    turnTimeoutSec: DEFAULT_TURN_TIMEOUT_SEC,
    minDrawMoves: 10
  });

  function createEmptyBoard() {
    return Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(0));
  }

  function isBoardFull(board) {
    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        if (board[r][c] === 0) return false;
      }
    }
    return true;
  }

  function startGame(roomId) {
    const room = rooms[roomId];
    if (!room || room.players.length !== 2) return false;
    if (!room.players.every(p => p.ready)) return false;

    const board = createEmptyBoard();
    const blackIdx = room.players.findIndex(p => p.position === 'black');
    room.status = 'playing';
    room.lastFinishedState = null;
    clearPendingUndo(room);
    clearTurnTimer(room);
    resetDrawState(room);
    room.gameState = {
      board,
      currentColor: 1,
      currentTurnIndex: blackIdx >= 0 ? blackIdx : 0,
      winner: null,
      lastMove: null,
      moveHistory: [],
      elapsedMs: { 1: 0, 2: 0 },
      turnStartedAt: Date.now(),
      turnTimeoutSec: 0,
      turnDeadlineAt: null,
      lastEval: null,
      evalHistory: []
    };

    broadcastToRoom(roomId, {
      type: 'gameStarted',
      roomInfo: getRoomInfo(roomId),
      gameState: buildPublicGameState(room)
    });

    resetTurnTimer(roomId);
    scheduleBotMove(roomId);
    return true;
  }

  function buildPublicGameState(room) {
    const gs = room.gameState;
    if (!gs) return null;
    return {
      board: gs.board,
      currentColor: gs.currentColor,
      currentTurnIndex: gs.currentTurnIndex,
      winner: gs.winner,
      lastMove: gs.lastMove,
      turnTimeoutSec: gs.turnTimeoutSec || 0,
      turnDeadlineAt: gs.turnDeadlineAt || null,
      moveHistory: Array.isArray(gs.moveHistory) ? gs.moveHistory : [],
      elapsedMs: gs.elapsedMs || null,
      turnStartedAt: gs.turnStartedAt || null,
      lastEval: gs.lastEval || null,
      spectatorCount: Array.isArray(room.spectators) ? room.spectators.length : 0,
      chatHistory: Array.isArray(room.chatHistory) ? room.chatHistory.slice(-30) : [],
      players: room.players.map(p => ({ name: p.name, position: p.position, isBot: !!p.isBot }))
    };
  }

  function firstSideWinrate(evalWinratePct, sideColor) {
    if (typeof evalWinratePct !== 'number' || !Number.isFinite(evalWinratePct)) return null;
    const pct = sideColor === 1 ? evalWinratePct : 100 - evalWinratePct;
    return Math.max(0, Math.min(100, Math.round(pct)));
  }

  function recordEvalHistory(gs, moveCount, firstSideWinrate, score) {
    if (!Array.isArray(gs.evalHistory)) gs.evalHistory = [];
    const entry = {
      moveCount,
      firstSideWinrate,
      score: score && typeof score === 'object'
        ? { type: score.type, value: score.value }
        : null
    };
    const idx = gs.evalHistory.findIndex(e => e && e.moveCount === moveCount);
    if (idx >= 0) {
      gs.evalHistory[idx] = entry;
    } else {
      gs.evalHistory.push(entry);
      gs.evalHistory.sort((a, b) => (a.moveCount || 0) - (b.moveCount || 0));
    }
  }

  function setEvalFromEngine(gs, evalWinrate, score = null) {
    if (!gs || evalWinrate === null || evalWinrate === undefined) return;
    if (typeof evalWinrate !== 'number' || !Number.isFinite(evalWinrate)) return;
    const len = Array.isArray(gs.moveHistory) ? gs.moveHistory.length : 0;
    gs.lastEval = { firstSideWinrate: evalWinrate, moveCount: len };
    gs._engineEvalMove = len;
    recordEvalHistory(gs, len, evalWinrate, score);
  }

  function clearStaleEvalAfterMove(gs) {
    if (!gs) return;
    const len = Array.isArray(gs.moveHistory) ? gs.moveHistory.length : 0;
    if (gs._engineEvalMove !== len) {
      gs.lastEval = null;
    }
  }

  function applyMoveEvalAfterMove(gs, pendingEval) {
    if (!gs) return;
    if (typeof pendingEval === 'number' && Number.isFinite(pendingEval)) {
      const len = Array.isArray(gs.moveHistory) ? gs.moveHistory.length : 0;
      gs.lastEval = { firstSideWinrate: pendingEval, moveCount: len };
      gs._engineEvalMove = len;
      return;
    }
    clearStaleEvalAfterMove(gs);
  }

  function stoneColorOfPlayer(player) {
    return player && player.position === 'white' ? 2 : 1;
  }

  function stoneColorOfIndex(room, idx) {
    const p = room.players[idx];
    return stoneColorOfPlayer(p);
  }

  function findPlayerIndex(room, ws) {
    return room.players.findIndex(p =>
      p.ws === ws || (ws.playerId && p.playerId && p.playerId === ws.playerId)
    );
  }

  function clearPendingUndo(room) {
    if (room) room.pendingUndo = null;
  }

  function buildGomokuReplayPayload(room, reason = '') {
    const gs = room && room.gameState;
    const history = gs && Array.isArray(gs.moveHistory) ? gs.moveHistory : [];
    if (history.length === 0) return null;
    const payload = {
      v: 1,
      boardSize: BOARD_SIZE,
      reason: String(reason || ''),
      moves: history.map(m => [m.row, m.col, m.color])
    };
    if (Array.isArray(gs.evalHistory) && gs.evalHistory.length > 0) {
      payload.evalHistory = gs.evalHistory.map(e => ({
        moveCount: e && e.moveCount,
        firstSideWinrate: e && e.firstSideWinrate,
        score: e && e.score && typeof e.score === 'object'
          ? { type: e.score.type, value: e.score.value }
          : null
      }));
    }
    return payload;
  }

  function recordGomokuMatch(room, { winnerName = '', scoreChanges = {}, reason = '' } = {}) {
    if (!room) return null;
    const gs = room.gameState;
    if (!gs || !Array.isArray(gs.evalHistory) || gs.evalHistory.length === 0) {
      return recordBoardMatch(userStore, { game: GAME, room, winnerName, scoreChanges, reason });
    }
    if (!userStore || typeof userStore.recordMatch !== 'function') return null;
    try {
      const moves = buildGomokuReplayPayload(room, reason);
      const matchId = userStore.recordMatch({
        game: GAME,
        roomId: room.id,
        winner: winnerName || '',
        players: (room.players || []).map(p => ({ name: p.name, position: p.position, isBot: !!p.isBot })),
        scoreChanges,
        moves
      });
      if (typeof userStore.checkMatchAchievements === 'function') {
        (room.players || []).forEach(p => {
          if (!p || !p.name || p.isBot) return;
          userStore.checkMatchAchievements(p.name, { game: GAME, won: winnerName === p.name });
        });
      }
      return matchId;
    } catch (e) {
      console.error('[gomoku] 写入战绩失败', { roomId: room.id, error: e.message });
      return null;
    }
  }

  function computeUndoCount(gs, requesterColor) {
    if (!gs || !gs.moveHistory || gs.moveHistory.length === 0) return 0;
    const last = gs.moveHistory[gs.moveHistory.length - 1];
    if (last.color === requesterColor) return 1;
    return Math.min(2, gs.moveHistory.length);
  }

  function applyUndo(room) {
    const gs = room.gameState;
    if (!gs || !gs.moveHistory || gs.moveHistory.length === 0) return 0;

    const requesterIdx = room.pendingUndo && room.pendingUndo.requesterIndex;
    const requesterColor = typeof requesterIdx === 'number'
      ? stoneColorOfIndex(room, requesterIdx)
      : null;
    const count = requesterColor != null
      ? computeUndoCount(gs, requesterColor)
      : 0;
    if (count <= 0) return 0;

    for (let i = 0; i < count; i++) {
      const m = gs.moveHistory.pop();
      if (!m) break;
      gs.board[m.row][m.col] = 0;
    }

    const last = gs.moveHistory.length ? gs.moveHistory[gs.moveHistory.length - 1] : null;
    gs.lastMove = last ? { row: last.row, col: last.col, color: last.color } : null;
    gs.winner = null;

    if (!last) {
      const blackIdx = room.players.findIndex(p => p.position === 'black');
      gs.currentTurnIndex = blackIdx >= 0 ? blackIdx : 0;
      gs.currentColor = 1;
    } else {
      const nextIdx = room.players.findIndex(p => stoneColorOfPlayer(p) !== last.color);
      gs.currentTurnIndex = nextIdx >= 0 ? nextIdx : 0;
      gs.currentColor = stoneColorOfIndex(room, gs.currentTurnIndex);
    }
    // 悔棋不倒扣累计用时，只刷新当前回合起点
    gs.turnStartedAt = Date.now();

    return count;
  }

  function handlePlaceStone(ws, msg, pendingEval = null) {
    if (!ws.roomId) return sendTo(ws, { type: 'error', message: '未进入房间' });
    const room = rooms[ws.roomId];
    if (!room || room.status !== 'playing' || !room.gameState) {
      return sendTo(ws, { type: 'error', message: '对局未进行中' });
    }

    clearPendingUndo(room);

    const gs = room.gameState;
    if (gs.winner) return;

    const idx = findPlayerIndex(room, ws);
    if (idx === -1) {
      return sendTo(ws, { type: 'error', message: '未在房间中' });
    }
    if (idx !== gs.currentTurnIndex) {
      antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'board_out_of_turn', detail: '五子棋非当前回合落子' });
      return sendTo(ws, { type: 'error', message: '还没轮到你' });
    }

    const row = parseInt(msg.row, 10);
    const col = parseInt(msg.col, 10);
    if (!Number.isFinite(row) || !Number.isFinite(col) ||
        row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) {
      antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'board_illegal_move', detail: '五子棋落子坐标越界' });
      return sendTo(ws, { type: 'error', message: '落子位置无效' });
    }
    if (gs.board[row][col] !== 0) {
      return sendTo(ws, { type: 'error', message: '该位置已有棋子' });
    }

    const player = room.players[idx];
    const color = stoneColorOfPlayer(player);
    gs.board[row][col] = color;
    gs.lastMove = { row, col, color };
    if (!gs.moveHistory) gs.moveHistory = [];
    gs.moveHistory.push({ row, col, color });
    dismissPendingDrawOnMove(room, idx);
    applyMoveEvalAfterMove(gs, pendingEval);

    if (checkWin(gs.board, row, col, color)) {
      gs.winner = color;
      clearPendingUndo(room);
      clearTurnTimer(room);
      clearRoomDisconnectTimers(room);
      resetDrawState(room);
      const winner = room.players[idx];
      const loser = room.players[1 - idx];
      const scoreChanges = {};
      if (winner && !winner.isBot) {
        userStore.adjustUserScore(winner.name, 10);
        scoreChanges[winner.name] = 10;
      }
      if (loser && !loser.isBot) {
        userStore.adjustUserScore(loser.name, -10);
        scoreChanges[loser.name] = -10;
      }
      const matchId = recordGomokuMatch(room, { winnerName: winner ? winner.name : '', scoreChanges, reason: 'five_in_row' });
      const endPayload = {
        type: 'gameEnd',
        winner: winner ? winner.name : null,
        winnerColor: color,
        matchId,
        gameState: buildPublicGameState(room)
      };
      room.lastFinishedState = {
        winner: endPayload.winner,
        winnerColor: endPayload.winnerColor,
        matchId,
        gameState: endPayload.gameState
      };
      broadcastToRoom(ws.roomId, endPayload);
      room.status = 'waiting';
      room.gameState = null;
      clearRematchState(room);
      room.players.forEach(p => { p.ready = !!p.isBot; });
      broadcastToRoom(ws.roomId, { type: 'readyUpdate', roomInfo: getRoomInfo(ws.roomId) });
      return;
    }

    if (isBoardFull(gs.board)) {
      gs.winner = 0;
      clearPendingUndo(room);
      clearTurnTimer(room);
      clearRoomDisconnectTimers(room);
      resetDrawState(room);
      const matchId = recordGomokuMatch(room, { winnerName: 'draw', scoreChanges: {}, reason: 'board_full' });
      const endPayload = {
        type: 'gameEnd',
        winner: null,
        winnerColor: 0,
        reason: 'board_full',
        matchId,
        gameState: buildPublicGameState(room)
      };
      room.lastFinishedState = {
        winner: null,
        winnerColor: 0,
        reason: 'board_full',
        matchId,
        gameState: endPayload.gameState
      };
      broadcastToRoom(ws.roomId, endPayload);
      room.status = 'waiting';
      room.gameState = null;
      clearRematchState(room);
      room.players.forEach(p => { p.ready = !!p.isBot; });
      broadcastToRoom(ws.roomId, { type: 'readyUpdate', roomInfo: getRoomInfo(ws.roomId) });
      return;
    }

    const nowTs = Date.now();
    const spent = Math.max(0, Math.min(nowTs - (gs.turnStartedAt || nowTs), 3600000));
    gs.elapsedMs[color] = (gs.elapsedMs[color] || 0) + spent;
    gs.turnStartedAt = nowTs;
    gs.currentTurnIndex = 1 - gs.currentTurnIndex;
    gs.currentColor = stoneColorOfIndex(room, gs.currentTurnIndex);

    broadcastToRoom(ws.roomId, {
      type: 'stonePlaced',
      row, col, color,
      gameState: buildPublicGameState(room)
    });

    resetTurnTimer(ws.roomId);
    scheduleBotMove(ws.roomId);
  }

  async function handleRequestAiHint(ws, _msg) {
    if (!ws.roomId) return sendTo(ws, { type: 'error', message: '未进入房间' });
    const room = rooms[ws.roomId];
    if (!room || room.status !== 'playing' || !room.gameState) {
      return sendTo(ws, { type: 'error', message: '对局未进行中' });
    }

    const gs = room.gameState;
    if (gs.winner) return sendTo(ws, { type: 'error', message: '对局已结束' });

    const idx = findPlayerIndex(room, ws);
    if (idx === -1) {
      return sendTo(ws, { type: 'error', message: '未在房间中' });
    }
    
    // 检查用户是否为 VIP（棋类 AI 提示权限）
    const player = room.players[idx];
    if (!player || !player.name) {
      return sendTo(ws, { type: 'error', message: '无法获取玩家信息' });
    }
    if (!userStore.userIsVip(player.name)) {
      return sendTo(ws, { type: 'error', message: '仅 VIP 用户可使用棋类 AI 提示' });
    }

    // 检查是否轮到该玩家
    if (idx !== gs.currentTurnIndex) {
      return sendTo(ws, { type: 'error', message: '还没轮到你下棋' });
    }

    if (player._hintInFlight) {
      return sendTo(ws, { type: 'error', message: 'AI 正在思考中，请稍候' });
    }
    const now = Date.now();
    if (AI_HINT_COOLDOWN_MS > 0 && player._lastAiHintAt && (now - player._lastAiHintAt) < AI_HINT_COOLDOWN_MS) {
      antiCheat?.recordViolation({ username: player.name, game: GAME, type: 'ai_hint_spam', detail: '五子棋 AI 提示冷却期内高频请求' });
      return sendTo(ws, { type: 'error', message: 'AI 提示冷却中，请稍后再试' });
    }
    player._lastAiHintAt = now;
    player._hintInFlight = true;

    // 调用 Rapfi 引擎获取最佳落子
    try {
      log.debug(`${player.name} 请求 AI 提示`);
      const color = stoneColorOfPlayer(player);
      const rapfiStatus = rapfi.getStatus();
      log.debug('Rapfi 引擎状态:', rapfiStatus);
      const expectedGs = gs;
      const expectedMoves = Array.isArray(expectedGs.moveHistory) ? expectedGs.moveHistory.length : 0;
      const expectedColor = expectedGs.currentColor;

      if (rapfiStatus.ok) {
        const result = await rapfi.findBestMove(expectedGs.moveHistory || []);
        const cur = rooms[ws.roomId];
        if (!cur || cur.status !== 'playing' || !cur.gameState) return;
        const curGs = cur.gameState;
        const curMoves = Array.isArray(curGs.moveHistory) ? curGs.moveHistory.length : 0;
        if (curGs !== expectedGs || curMoves !== expectedMoves || curGs.currentColor !== expectedColor || curGs.winner) return;
        log.debug('Rapfi 返回:', result);
        if (result) {
          let evalWinrate = firstSideWinrate(result.winratePct, color);
          if (evalWinrate !== null) {
            setEvalFromEngine(curGs, evalWinrate, toFirstSideScore(result.score, color));
          } else {
            evalWinrate = null;
          }
          return sendTo(ws, {
            type: 'aiHint',
            row: result.row,
            col: result.col,
            winRate: null,
            evalWinrate,
            source: 'rapfi'
          });
        }
      }

      // Rapfi 不可用，使用内置 AI（不伪造胜率）
      log.debug('回退到内置 AI...');
      const curGs = room.gameState;
      const fallbackMove = findBestMove(curGs.board, color);
      if (fallbackMove) {
        return sendTo(ws, {
          type: 'aiHint',
          row: fallbackMove.row,
          col: fallbackMove.col,
          winRate: null,
          evalWinrate: null,
          source: 'builtin'
        });
      }
      
      sendTo(ws, { type: 'error', message: 'AI 引擎暂时不可用' });
    } catch (error) {
      console.error('[gomoku] AI 提示失败:', error);
      sendTo(ws, { type: 'error', message: 'AI 计算失败，请稍后再试' });
    } finally {
      player._hintInFlight = false;
    }
  }

  async function handleRequestAnalysis(ws, _msg) {
    if (!ws.roomId) return sendTo(ws, { type: 'error', message: '未进入房间' });
    const room = rooms[ws.roomId];
    if (!room) return sendTo(ws, { type: 'error', message: '房间不存在' });
    const gs = room.gameState || (room.lastFinishedState && room.lastFinishedState.gameState) || null;
    if (!gs) return sendTo(ws, { type: 'error', message: '对局未进行中' });

    const isBotRoom = Array.isArray(room.players) && room.players.some(p => p && p.isBot);
    const isSpectator = Boolean(ws.isSpectator);
    const isFinished = room.status !== 'playing' || Boolean(gs.winner);
    if (!isBotRoom && !isSpectator && !isFinished) {
      return sendTo(ws, { type: 'error', message: '人人对局进行中暂不开放持续 AI 分析' });
    }
    if (ws._analysisInFlight) return;
    ws._analysisInFlight = true;

    const expectedGs = gs;
    const expectedMoves = Array.isArray(expectedGs.moveHistory) ? expectedGs.moveHistory.length : 0;
    const expectedColor = expectedGs.currentColor === 2 ? 2 : 1;
    const expectedStatus = room.status;
    const expectedWinner = expectedGs.winner || null;

    try {
      let rawCandidates = null;
      try {
        if (typeof rapfi.analyzePosition === 'function') {
          rawCandidates = await rapfi.analyzePosition(expectedGs.moveHistory || [], {
            maxCandidates: 3,
            maxTimeMs: 500
          });
        }
      } catch (error) {
        console.error('[gomoku] 候选分析失败:', error && error.message ? error.message : error);
        rawCandidates = null;
      }

      const cur = rooms[ws.roomId];
      if (!cur) return;
      const curGs = cur.gameState || (cur.lastFinishedState && cur.lastFinishedState.gameState) || null;
      const curMoves = curGs && Array.isArray(curGs.moveHistory) ? curGs.moveHistory.length : -1;
      if (
        !curGs ||
        cur.status !== expectedStatus ||
        curGs !== expectedGs ||
        curMoves !== expectedMoves ||
        (curGs.currentColor === 2 ? 2 : 1) !== expectedColor ||
        (curGs.winner || null) !== expectedWinner
      ) {
        return;
      }

      const toFirstWinratePct = (v) => {
        if (typeof v !== 'number' || !Number.isFinite(v)) return null;
        const first = expectedColor === 2 ? 100 - v : v;
        return Math.max(0, Math.min(100, Math.round(first * 10) / 10));
      };
      const rawList = Array.isArray(rawCandidates)
        ? rawCandidates.filter(c => c && Number.isInteger(c.row) && Number.isInteger(c.col))
        : [];
      if (rawList.length === 0) {
        return sendTo(ws, {
          type: 'aiAnalysis',
          moveCount: expectedMoves,
          evalWinrate: null,
          score: null,
          candidates: [],
          source: null
        });
      }
      const candidates = rawList.map(c => ({
        row: c.row,
        col: c.col,
        winratePct: toFirstWinratePct(c.winratePct),
        score: toFirstSideScore(c.score, expectedColor),
        pv: Array.isArray(c.pv)
          ? c.pv.map(p => ({ row: p.row, col: p.col, label: p.label }))
          : []
      }));
      const evalWinrate = candidates[0].winratePct;
      const score = candidates[0].score;
      if (evalWinrate !== null) {
        setEvalFromEngine(expectedGs, evalWinrate, score);
      }
      return sendTo(ws, {
        type: 'aiAnalysis',
        moveCount: expectedMoves,
        evalWinrate,
        score,
        candidates,
        source: 'rapfi'
      });
    } finally {
      ws._analysisInFlight = false;
    }
  }

  function finishUndo(room, roomId, requester) {
    const undoCount = applyUndo(room);
    const requesterName = requester ? requester.name : '';
    clearPendingUndo(room);
    if (undoCount <= 0) {
      return sendTo(requester && requester.ws, { type: 'error', message: '无法悔棋' });
    }
    clearStaleEvalAfterMove(room.gameState);
    broadcastToRoom(roomId, {
      type: 'undoDone',
      requesterName,
      undoCount,
      gameState: buildPublicGameState(room)
    });
    resetTurnTimer(roomId);
    scheduleBotMove(roomId);
  }

  function handleRequestUndo(ws) {
    if (!ws.roomId) return sendTo(ws, { type: 'error', message: '未进入房间' });
    const room = rooms[ws.roomId];
    if (!room || room.status !== 'playing' || !room.gameState) {
      return sendTo(ws, { type: 'error', message: '对局未进行中' });
    }
    if (room.pendingUndo) {
      return sendTo(ws, { type: 'error', message: '已有悔棋请求等待回应' });
    }

    const gs = room.gameState;
    if (gs.winner) return sendTo(ws, { type: 'error', message: '对局已结束' });
    if (!gs.moveHistory || gs.moveHistory.length === 0) {
      return sendTo(ws, { type: 'error', message: '尚无落子，无法悔棋' });
    }

    const requesterIdx = findPlayerIndex(room, ws);
    if (requesterIdx === -1) {
      return sendTo(ws, { type: 'error', message: '未在房间中' });
    }

    const requesterColor = stoneColorOfIndex(room, requesterIdx);
    const undoCount = computeUndoCount(gs, requesterColor);
    if (undoCount <= 0) {
      return sendTo(ws, { type: 'error', message: '无法悔棋' });
    }

    const requester = room.players[requesterIdx];
    const opponentIdx = 1 - requesterIdx;
    const opponent = room.players[opponentIdx];

    if (!opponent) {
      return sendTo(ws, { type: 'error', message: '对手不在房间中' });
    }

    if (opponent.isBot) {
      room.pendingUndo = { requesterIndex: requesterIdx, requesterName: requester.name };
      return finishUndo(room, ws.roomId, requester);
    }

    room.pendingUndo = {
      requesterIndex: requesterIdx,
      requesterName: requester.name,
      undoCount
    };

    sendTo(ws, {
      type: 'undoPending',
      undoCount,
      message: '已发送悔棋请求，等待对方回应…'
    });
    sendTo(opponent.ws, {
      type: 'undoRequest',
      requesterName: requester.name,
      undoCount
    });
  }

  function handleRespondUndo(ws, msg) {
    if (!ws.roomId) return sendTo(ws, { type: 'error', message: '未进入房间' });
    const room = rooms[ws.roomId];
    if (!room || !room.pendingUndo) {
      return sendTo(ws, { type: 'error', message: '没有待处理的悔棋请求' });
    }

    const responderIdx = findPlayerIndex(room, ws);
    const pending = room.pendingUndo;
    const requesterIdx = pending.requesterIndex;
    if (responderIdx === -1 || responderIdx === requesterIdx) {
      return sendTo(ws, { type: 'error', message: '无权处理该悔棋请求' });
    }

    const requester = room.players[requesterIdx];
    const accept = msg.accept === true;

    if (!accept) {
      clearPendingUndo(room);
      if (requester && requester.ws) {
        sendTo(requester.ws, {
          type: 'undoRejected',
          message: '对方拒绝了你的悔棋请求'
        });
      }
      return;
    }

    if (!room.gameState || room.status !== 'playing') {
      clearPendingUndo(room);
      return sendTo(ws, { type: 'error', message: '对局已结束，无法悔棋' });
    }

    finishUndo(room, ws.roomId, requester);
  }

  function scheduleBotMove(roomId) {
    const room = rooms[roomId];
    if (!room || room.status !== 'playing' || !room.gameState || room.gameState.winner) return;
    const idx = room.gameState.currentTurnIndex;
    const player = room.players[idx];
    log.debug('scheduleBotMove', { idx, player: player?.name, isBot: player?.isBot });
    if (!player || !player.isBot) return;

    setTimeout(() => {
      (async () => {
        const r2 = rooms[roomId];
        if (!r2 || r2.status !== 'playing' || !r2.gameState) return;
        const expectedGs = r2.gameState;
        const expectedMoves = expectedGs.moveHistory.length;
        const isStale = (cur) => !cur || cur.status !== 'playing' || !cur.gameState ||
          cur.gameState !== expectedGs || cur.gameState.winner ||
          cur.gameState.currentTurnIndex !== idx ||
          cur.gameState.moveHistory.length !== expectedMoves;
        try {
          let move = await rapfi.findBestMove(expectedGs.moveHistory);
          const cur = rooms[roomId];
          if (isStale(cur)) return;
          let pendingEval = null;
          if (move) {
            pendingEval = firstSideWinrate(move.winratePct, cur.gameState.currentColor);
            log.debug('机器人落子: Rapfi', move);
          } else {
            move = findBestMove(cur.gameState.board, cur.gameState.currentColor, {
              timeLimitMs: 3000,
              maxDepth: 12
            });
            log.debug('机器人落子: JS AI', move);
          }
          if (!move) {
            log.error('机器人无法落子（move 为 null）');
            return;
          }
          handlePlaceStone(player.ws, move, pendingEval);
        } catch (e) {
          const cur = rooms[roomId];
          if (isStale(cur)) return;
          log.error('机器人落子失败:', e.message);
          const move = findBestMove(cur.gameState.board, cur.gameState.currentColor, {
            timeLimitMs: 3000,
            maxDepth: 12
          });
          if (move) {
            log.debug('机器人落子: JS AI (fallback)', move);
            handlePlaceStone(player.ws, move);
          } else {
            log.error('JS AI fallback 也失败');
          }
        }
      })().catch((err) => log.error('机器人落子异常:', err.message));
    }, 50);
  }

  function sendRoomJoinState(ws, roomId, position, playerName, room) {
    const payload = {
      roomId,
      position,
      playerName,
      roomInfo: getRoomInfo(roomId)
    };
    if (room.status === 'playing' && room.gameState) {
      payload.gameState = buildPublicGameState(room);
    } else if (room.status === 'waiting' && room.lastFinishedState) {
      payload.finishedState = room.lastFinishedState;
    }
    return payload;
  }

  function handleJoinRoom(ws, msg) {
    const sess = auth.requireWsSession(ws);
    if (!sess) return sendTo(ws, { type: 'error', message: '未登录，请重新登录' });

    const roomId = parseInt(msg.roomId, 10);
    const room = rooms[roomId];
    if (!room) return sendTo(ws, { type: 'error', message: '房间不存在' });

    const playerId = msg.playerId || ws.playerId;
    const name = sess.username;

    const alreadyByWs = room.players.find(p => p.ws === ws);
    if (alreadyByWs) {
      ws.playerId = playerId || ws.playerId;
      return replyRoomPresence(ws, roomId, alreadyByWs, room);
    }

    if (playerId) {
      const timer = disconnectTimers.get(playerId);
      if (timer) { clearTimeout(timer); disconnectTimers.delete(playerId); }

      const alreadyById = room.players.find(p => p.playerId === playerId);
      if (alreadyById) {
        alreadyById.ws = ws;
        clearDisconnectPending(alreadyById);
        ws.playerId = playerId;
        return replyRoomPresence(ws, roomId, alreadyById, room);
      }
    }

    if (room.status === 'playing') return sendTo(ws, { type: 'error', message: '游戏进行中，无法加入' });

    if (room.players.some(p => p.name === name && p.playerId !== playerId)) {
      return sendTo(ws, { type: 'error', message: '昵称已被使用' });
    }
    for (const r of Object.values(rooms)) {
      if (r.id !== roomId && r.players.some(p => p.name === name)) {
        return sendTo(ws, { type: 'nameDuplicate', message: '你已在其他房间' });
      }
    }

    if (room.players.length >= 2) return sendTo(ws, { type: 'error', message: '房间已满' });

    const positions = ['black', 'white'];
    const used = room.players.map(p => p.position);
    let position;
    const preferred = msg.position;
    if (preferred === 'black' || preferred === 'white') {
      if (used.includes(preferred)) {
        return sendTo(ws, {
          type: 'error',
          message: preferred === 'black' ? '黑棋席位已被占用' : '白棋席位已被占用'
        });
      }
      position = preferred;
    } else {
      position = positions.find(p => !used.includes(p)) || 'black';
    }

    const player = {
      name,
      position,
      playerId: ws.playerId || playerId,
      ws,
      ready: false,
      isBot: false
    };
    room.players.push(player);
    ws.roomId = roomId;
    ws.position = position;
    ws.playerName = name;
    ws.currentPage = 'room';
    playerRegistry.set(ws.playerId, { name, roomId, position });

    sendTo(ws, {
      type: 'joinedRoom',
      ...sendRoomJoinState(ws, roomId, position, name, room)
    });
    broadcastToRoom(roomId, {
      type: 'playerJoined',
      playerName: name,
      position,
      roomInfo: getRoomInfo(roomId)
    }, ws);
    broadcastRoomList();
  }

  function clearRematchState(room) {
    if (!room || !room.players) return;
    room.players.forEach(p => {
      if (!p) return;
      p.rematchReady = false;
      delete p.rematchPosition;
    });
  }

  function findHumanPlayer(room, ws) {
    return room.players.find(p => p && !p.isBot && (
      p.ws === ws ||
      (ws.playerId && p.playerId === ws.playerId) ||
      (ws.playerName && p.name === ws.playerName)
    ));
  }

  function handleRematch(ws, msg) {
    let roomId = ws.roomId;
    if (!roomId && ws.playerId) {
      const info = playerRegistry.get(ws.playerId);
      if (info && info.roomId) {
        roomId = info.roomId;
        ws.roomId = roomId;
      }
    }
    const room = roomId ? rooms[roomId] : null;
    if (!room || room.status !== 'waiting' || room.gameState) {
      return sendTo(ws, { type: 'error', message: '当前无法再来一局' });
    }

    const position = msg.position;
    if (position !== 'black' && position !== 'white') {
      return sendTo(ws, { type: 'error', message: '请选择执黑或执白' });
    }

    const player = findHumanPlayer(room, ws);
    if (!player) {
      return sendTo(ws, { type: 'error', message: '未找到玩家信息，请刷新页面后重试' });
    }
    player.ws = ws;

    const humans = room.players.filter(p => p && !p.isBot);
    const bot = room.players.find(p => p && p.isBot);

    if (humans.length === 1 && bot) {
      if (!userStore.userIsVip(player.name)) {
        return sendTo(ws, { type: 'error', message: '仅 VIP 用户可使用棋类机器人' });
      }
      player.position = position;
      bot.position = position === 'black' ? 'white' : 'black';
      player.ready = true;
      bot.ready = true;
      ws.position = position;
      playerRegistry.set(ws.playerId, { name: player.name, roomId, position });
      clearRematchState(room);
      sendTo(ws, { type: 'rematchAck', position, waiting: false });
      if (!startGame(roomId)) {
        player.ready = false;
        return sendTo(ws, { type: 'error', message: '开始新局失败，请返回房间重试' });
      }
      return;
    }

    if (humans.length === 2) {
      const other = humans.find(p => p !== player);
      if (!other) return;

      if (other.rematchReady && other.rematchPosition === position) {
        return sendTo(ws, { type: 'error', message: '对手已选该颜色，请选另一色' });
      }

      player.rematchReady = true;
      player.rematchPosition = position;

      if (other.rematchReady && other.rematchPosition) {
        player.position = position;
        other.position = other.rematchPosition;
        player.ready = true;
        other.ready = true;
        ws.position = position;
        if (other.ws) other.ws.position = other.position;
        playerRegistry.set(player.playerId, { name: player.name, roomId, position });
        playerRegistry.set(other.playerId, { name: other.name, roomId, position: other.position });
        clearRematchState(room);
        if (!startGame(roomId)) {
          player.ready = false;
          other.ready = false;
          return sendTo(ws, { type: 'error', message: '开始新局失败，请返回房间重试' });
        }
        return;
      }

      broadcastToRoom(roomId, {
        type: 'rematchPending',
        playerName: player.name,
        position,
        roomInfo: getRoomInfo(roomId)
      });
      return sendTo(ws, { type: 'rematchAck', position, waiting: true });
    }

    sendTo(ws, { type: 'error', message: '房间人数不足，无法再来一局' });
  }

  const {
    replyRoomPresence,
    handleLeaveRoom,
    handleAddBotToSeat,
    handleRemoveBot,
    handleReady,
    handleIdentify,
    resetTurnTimer,
    dismissPendingDrawOnMove,
    handleOfferDraw,
    handleRespondDraw
  } = createBoardHandlers({
    auth,
    positions: ['black', 'white'],
    buildPublicGameState,
    startGame,
    botStartDelayMs: 800,
    onPlayerLeft: (room) => clearRematchState(room),
    stoneColorOfIndex,
    onGameEnded: (room) => {
      clearPendingUndo(room);
      clearRematchState(room);
    }
  });

  function handleResign(ws) {
    if (!ws.roomId) return sendTo(ws, { type: 'error', message: '未进入房间' });
    const room = rooms[ws.roomId];
    if (!room || room.status !== 'playing' || !room.gameState || room.gameState.winner) {
      return sendTo(ws, { type: 'error', message: '对局未进行中' });
    }
    const idx = findPlayerIndex(room, ws);
    if (idx === -1) return sendTo(ws, { type: 'error', message: '未在房间中' });

    const loser = room.players[idx];
    const opponentIdx = 1 - idx;
    const opponent = room.players[opponentIdx];
    if (!opponent) return;
    const winnerColor = stoneColorOfIndex(room, opponentIdx);
    const winnerName = opponent.name;
    const scoreChanges = {};
    if (!opponent.isBot && winnerName) {
      userStore.adjustUserScore(winnerName, 10);
      scoreChanges[winnerName] = 10;
    }
    if (loser && !loser.isBot && loser.name) {
      userStore.adjustUserScore(loser.name, -10);
      scoreChanges[loser.name] = -10;
    }

    room.gameState.winner = winnerColor;
    clearPendingUndo(room);
    clearTurnTimer(room);
    clearRoomDisconnectTimers(room);
    resetDrawState(room);
    const matchId = recordGomokuMatch(room, { winnerName, scoreChanges, reason: 'resign' });

    const endPayload = {
      type: 'gameEnd',
      winner: winnerName,
      winnerColor,
      reason: 'resign',
      matchId,
      gameState: buildPublicGameState(room)
    };
    room.lastFinishedState = {
      winner: winnerName,
      winnerColor,
      reason: 'resign',
      matchId,
      gameState: endPayload.gameState
    };
    broadcastToRoom(ws.roomId, endPayload);

    room.status = 'waiting';
    room.gameState = null;
    clearRematchState(room);
    room.players.forEach(p => { p.ready = !!p.isBot; });
    broadcastToRoom(ws.roomId, { type: 'readyUpdate', roomInfo: getRoomInfo(ws.roomId) });
  }

  function handleMessage(ws, msg) {
    switch (msg.type) {
      case 'identify': return handleIdentify(ws, msg);
      case 'setPage': ws.currentPage = msg.page; break;
      case 'getRooms': return sendTo(ws, { type: 'roomListUpdate', rooms: getAllRooms() });
      case 'clientPing': return sendTo(ws, { type: 'clientPong' });
      case 'joinRoom': return handleJoinRoom(ws, msg);
      case 'leaveRoom': return handleLeaveRoom(ws);
      case 'ready': return handleReady(ws, true);
      case 'cancelReady': return handleReady(ws, false);
      case 'addBotToSeat': return handleAddBotToSeat(ws, msg);
      case 'removeBot': return handleRemoveBot(ws, msg);
      case 'setTimeControl': return handleSetTimeControl(ws, msg);
      case 'placeStone': return handlePlaceStone(ws, msg);
      case 'requestAiHint': return handleRequestAiHint(ws, msg);
      case 'requestAnalysis': return handleRequestAnalysis(ws, msg);
      case 'requestUndo': return handleRequestUndo(ws);
      case 'respondUndo': return handleRespondUndo(ws, msg);
      case 'rematch': return handleRematch(ws, msg);
      case 'resign': return handleResign(ws);
      case 'offerDraw': return handleOfferDraw(ws);
      case 'respondDraw': return handleRespondDraw(ws, msg);
      case 'chat': return handleBoardChat(ws, msg);
    }
  }

  setupWebSocket({ handleMessage, handleLeaveRoom });

  const rapfiStatus = rapfi.getStatus();
  if (rapfiStatus.ok) {
    console.log(`[gomoku] Rapfi 引擎已启用: ${rapfiStatus.path}`);
  } else if (rapfiStatus.reason === 'noexec') {
    console.log(`[gomoku] Rapfi 文件存在但无执行权限，请 chmod +x: ${rapfiStatus.path}`);
    console.log('[gomoku] 机器人暂时使用内置 JS AI');
  } else {
    console.log('[gomoku] Rapfi 未找到，机器人使用内置 JS AI（见 app/engines/rapfi/README.md）');
  }

  return { name: 'gomoku', wss, rooms, getAllRooms, checkReconnect, createInviteRoom: findOrCreateEmptyRoom };
}

module.exports = { attach, toFirstSideScore, validateGomokuAnalyzeRequest };
