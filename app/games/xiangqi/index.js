/**
 * 中国象棋游戏后端
 * 基于 WebSocket 实时通信，支持人机对战
 */

const path = require('path');
const pikafish = require('../../engines/pikafish');
const { createInitialBoard, getLegalMoves, isKingInCheck, evaluateBoard, findBestMove } = require('./ai');
const {
  clearDisconnectPending,
  parseTurnTimeoutEnv,
  mountBoardGameStatic,
  createBoardRoomInfra,
  requireAdminGameSession,
  recordBoardMatch
} = require('../board-common');

const BOARD_ROWS = 10;
const BOARD_COLS = 9;
const MAX_ROOMS = 10;
const DISCONNECT_GRACE_MS = 60000;
const FAST_DISCONNECT_GRACE_MS = 5000;
const GAME = 'xiangqi';
const DEFAULT_TURN_TIMEOUT_SEC = parseTurnTimeoutEnv('XIANGQI_TURN_TIMEOUT_SEC', 90);

function scoreToWinratePct(score, scale) {
  if (!Number.isFinite(score)) return 50;
  const clamped = Math.max(-20, Math.min(20, score / scale));
  const pct = Math.round(100 / (1 + Math.exp(-clamped)));
  return Math.max(1, Math.min(99, pct));
}

function attach(app, server, deps) {
  const { auth, users: userStore, security } = deps;
  const antiCheat = security && security.antiCheat;
  const AI_HINT_COOLDOWN_MS = Math.max(0, Number(process.env.AI_HINT_COOLDOWN_MS) || 3000);
  const PUBLIC_DIR = path.join(__dirname, '../../public/xiangqi');
  const RULES_FILE = path.join(__dirname, 'rules.md');

  mountBoardGameStatic(app, { game: GAME, auth, publicDir: PUBLIC_DIR, rulesFile: RULES_FILE });

  // Pikafish 引擎配置 API（仅管理员）
  app.post('/api/xiangqi/pikafish/config', (req, res) => {
    if (!requireAdminGameSession(req, res, auth, userStore, GAME)) return;
    const { depth, timeoutSec, threads } = req.body || {};
    const config = {};
    
    if (depth !== undefined) config.depth = depth;
    if (timeoutSec !== undefined) config.timeoutSec = timeoutSec;
    if (threads !== undefined) config.threads = threads;
    
    const success = pikafish.updateConfig(config);
    if (success) {
      console.log('[xiangqi] 管理员更新 Pikafish 配置:', config);
      return res.json({ ok: true, message: '配置已更新' });
    }
    return res.json({ ok: false, message: '配置更新失败' });
  });

  app.get('/api/xiangqi/pikafish/config', (req, res) => {
    if (!requireAdminGameSession(req, res, auth, userStore, GAME)) return;
    const status = pikafish.getStatus();
    res.json({
      ok: status.ok,
      config: pikafish.getConfig ? pikafish.getConfig() : null
    });
  });

  // 房间与对局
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

  function computeBuiltinWinrate(gs) {
    if (!gs || !Array.isArray(gs.board)) return 50;
    const raw = evaluateBoard(gs.board, 1);
    return scoreToWinratePct(raw, 300);
  }

  function roomNeedsEval(room) {
    if (!room) return false;
    const hasBot = Array.isArray(room.players) && room.players.some(p => p && p.isBot);
    const hasSpectator = Array.isArray(room.spectators) && room.spectators.length > 0;
    return hasBot || hasSpectator;
  }

  function setEvalFromEngine(gs, evalWinrate) {
    if (!gs || evalWinrate === null) return;
    const len = Array.isArray(gs.moveHistory) ? gs.moveHistory.length : 0;
    gs.lastEval = { firstSideWinrate: evalWinrate, moveCount: len };
    gs._engineEvalMove = len;
  }

  function applyEvalFallback(room) {
    const gs = room && room.gameState;
    if (!gs) return;
    const len = Array.isArray(gs.moveHistory) ? gs.moveHistory.length : 0;
    if (gs._engineEvalMove === len - 1 && gs.lastEval) {
      gs.lastEval = { firstSideWinrate: gs.lastEval.firstSideWinrate, moveCount: len };
      gs._engineEvalMove = null;
      return;
    }
    gs._engineEvalMove = null;
    if (!roomNeedsEval(room)) return;
    gs.lastEval = { firstSideWinrate: computeBuiltinWinrate(gs), moveCount: len };
  }

  function stoneColorOfPlayer(player) {
    return player && player.position === 'red' ? 1 : 2;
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

  function startGame(roomId) {
    const room = rooms[roomId];
    if (!room || room.players.length !== 2) return false;
    if (!room.players.every(p => p.ready)) return false;

    const board = createInitialBoard();
    const redIdx = room.players.findIndex(p => p.position === 'red');

    room.status = 'playing';
    room.lastFinishedState = null;
    clearTurnTimer(room);
    resetDrawState(room);
    room.gameState = {
      board,
      currentColor: 1, // 红方先手
      currentTurnIndex: redIdx >= 0 ? redIdx : 0,
      winner: null,
      lastMove: null,
      moveHistory: [],
      elapsedMs: { red: 0, black: 0 },
      turnStartedAt: Date.now(),
      turnTimeoutSec: 0,
      turnDeadlineAt: null,
      lastEval: null
    };
    if (roomNeedsEval(room)) {
      room.gameState.lastEval = { firstSideWinrate: computeBuiltinWinrate(room.gameState), moveCount: 0 };
    }

    broadcastToRoom(roomId, {
      type: 'gameStarted',
      roomInfo: getRoomInfo(roomId),
      gameState: buildPublicGameState(room)
    });

    resetTurnTimer(roomId);
    scheduleBotMove(roomId);
    return true;
  }

  function checkGameEnd(room) {
    const gs = room.gameState;
    const currentColor = gs.currentColor;
    const currentPlayerIdx = gs.currentTurnIndex;
    const currentPlayer = room.players[currentPlayerIdx];

    const moves = getLegalMoves(gs.board, currentColor);
    if (moves.length > 0) return null;

    // 无合法走法，检查是被将军还是困毙
    const inCheck = isKingInCheck(gs.board, currentColor);

    if (inCheck) {
      // 被将死，另一方获胜
      const winnerIdx = 1 - currentPlayerIdx;
      const winner = room.players[winnerIdx];
      const loser = currentPlayer;

      const scoreChanges = {};
      if (winner && !winner.isBot) {
        userStore.adjustUserScore(winner.name, 10);
        scoreChanges[winner.name] = 10;
      }
      if (loser && !loser.isBot) {
        userStore.adjustUserScore(loser.name, -10);
        scoreChanges[loser.name] = -10;
      }

      gs.winner = stoneColorOfPlayer(winner);
      const matchId = recordBoardMatch(userStore, { game: GAME, room, winnerName: winner ? winner.name : '', scoreChanges, reason: 'checkmate' });
      return { winner: winner ? winner.name : null, winnerColor: gs.winner, matchId };
    } else {
      // 困毙（和棋）
      const matchId = recordBoardMatch(userStore, { game: GAME, room, winnerName: 'draw', scoreChanges: {}, reason: 'stalemate' });
      return { winner: null, winnerColor: 0, matchId }; // 0 表示和棋
    }
  }

  function handleMove(ws, msg) {
    if (!ws.roomId) return sendTo(ws, { type: 'error', message: '未进入房间' });
    const room = rooms[ws.roomId];
    if (!room || room.status !== 'playing' || !room.gameState) {
      return sendTo(ws, { type: 'error', message: '对局未进行中' });
    }

    const gs = room.gameState;
    if (gs.winner) return;

    const idx = findPlayerIndex(room, ws);
    if (idx === -1) {
      return sendTo(ws, { type: 'error', message: '未在房间中' });
    }
    if (idx !== gs.currentTurnIndex) {
      antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'board_out_of_turn', detail: '象棋非当前回合走子' });
      return sendTo(ws, { type: 'error', message: '还没轮到你' });
    }

    const fromRow = parseInt(msg.fromRow, 10);
    const fromCol = parseInt(msg.fromCol, 10);
    const toRow = parseInt(msg.toRow, 10);
    const toCol = parseInt(msg.toCol, 10);

    if (!Number.isFinite(fromRow) || !Number.isFinite(fromCol) ||
        !Number.isFinite(toRow) || !Number.isFinite(toCol)) {
      return sendTo(ws, { type: 'error', message: '走法格式错误' });
    }
    if (fromRow < 0 || fromRow >= BOARD_ROWS || fromCol < 0 || fromCol >= BOARD_COLS) {
      return sendTo(ws, { type: 'error', message: '起点位置无效' });
    }
    if (toRow < 0 || toRow >= BOARD_ROWS || toCol < 0 || toCol >= BOARD_COLS) {
      return sendTo(ws, { type: 'error', message: '终点位置无效' });
    }

    const player = room.players[idx];
    const color = stoneColorOfPlayer(player);
    const piece = gs.board[fromRow][fromCol];

    // 验证走法
    const legalMoves = getLegalMoves(gs.board, color);
    const isLegal = legalMoves.some(m =>
      m.fromRow === fromRow && m.fromCol === fromCol &&
      m.toRow === toRow && m.toCol === toCol
    );

    if (!isLegal) {
      antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'board_illegal_move', detail: '象棋非法走法' });
      return sendTo(ws, { type: 'error', message: '非法的走法' });
    }

    // 执行走法
    const captured = gs.board[toRow][toCol];
    gs.board[toRow][toCol] = piece;
    gs.board[fromRow][fromCol] = 0;
    gs.lastMove = { fromRow, fromCol, toRow, toCol, color, captured };
    if (!gs.moveHistory) gs.moveHistory = [];
    gs.moveHistory.push({ fromRow, fromCol, toRow, toCol, color, piece, captured });
    dismissPendingDrawOnMove(room, idx);
    applyEvalFallback(room);

    // 检查游戏结束
    const endResult = checkGameEnd(room);
    if (endResult) {
      gs.winner = endResult.winnerColor;
      clearTurnTimer(room);
      clearRoomDisconnectTimers(room);
      resetDrawState(room);
      room.lastFinishedState = {
        winner: endResult.winner,
        winnerColor: endResult.winnerColor,
        matchId: endResult.matchId ?? null,
        gameState: buildPublicGameState(room)
      };

      const endPayload = {
        type: 'gameEnd',
        winner: endResult.winner,
        winnerColor: endResult.winnerColor,
        matchId: endResult.matchId ?? null,
        gameState: buildPublicGameState(room)
      };
      broadcastToRoom(ws.roomId, endPayload);

      room.status = 'waiting';
      room.gameState = null;
      room.players.forEach(p => { p.ready = !!p.isBot; });
      broadcastToRoom(ws.roomId, { type: 'readyUpdate', roomInfo: getRoomInfo(ws.roomId) });
      return;
    }

    const nowTs = Date.now();
    const spent = Math.max(0, Math.min(nowTs - (gs.turnStartedAt || nowTs), 3600000));
    const prevSide = color === 1 ? 'red' : 'black';
    gs.elapsedMs[prevSide] = (gs.elapsedMs[prevSide] || 0) + spent;
    gs.turnStartedAt = nowTs;
    gs.currentTurnIndex = 1 - gs.currentTurnIndex;
    gs.currentColor = stoneColorOfIndex(room, gs.currentTurnIndex);

    const moveMsg = {
      type: 'moveMade',
      fromRow, fromCol, toRow, toCol, color,
      gameState: buildPublicGameState(room)
    };
    // console.log('[xiangqi] 广播 moveMade:', moveMsg);
    broadcastToRoom(ws.roomId, moveMsg);

    resetTurnTimer(ws.roomId);
    scheduleBotMove(ws.roomId);
  }

  function normalizeXiangqiMove(move) {
    if (!move) return null;
    const fromRow = move.from ? move.from.row : move.fromRow;
    const fromCol = move.from ? move.from.col : move.fromCol;
    const toRow = move.to ? move.to.row : move.toRow;
    const toCol = move.to ? move.to.col : move.toCol;
    if (![fromRow, fromCol, toRow, toCol].every(Number.isFinite)) return null;
    return { fromRow, fromCol, toRow, toCol };
  }

  function handleHint(ws) {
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

    const player = room.players[idx];
    if (!player || !player.name) {
      return sendTo(ws, { type: 'error', message: '无法获取玩家信息' });
    }
    if (!userStore.userIsVip(player.name)) {
      return sendTo(ws, { type: 'error', message: '仅 VIP 用户可使用棋类 AI 提示' });
    }

    if (idx !== gs.currentTurnIndex) {
      return sendTo(ws, { type: 'error', message: '还没轮到你' });
    }

    if (player._hintInFlight) {
      return sendTo(ws, { type: 'error', message: 'AI 正在思考中，请稍候' });
    }
    const now = Date.now();
    if (AI_HINT_COOLDOWN_MS > 0 && player._lastAiHintAt && (now - player._lastAiHintAt) < AI_HINT_COOLDOWN_MS) {
      antiCheat?.recordViolation({ username: player.name, game: GAME, type: 'ai_hint_spam', detail: '象棋 AI 提示冷却期内高频请求' });
      return sendTo(ws, { type: 'error', message: 'AI 提示冷却中，请稍后再试' });
    }
    player._lastAiHintAt = now;
    player._hintInFlight = true;

    const color = stoneColorOfPlayer(player);

    // 优先使用 Pikafish 引擎，不可用时回退内置轻量 AI
    (async () => {
      try {
        let evalWinrate = null;
        let rawMove = await pikafish.findBestMove(gs.board, color);
        if (!room || room.status !== 'playing' || !room.gameState) return;
        const curGs = room.gameState;
        if (rawMove && typeof rawMove.winratePct === 'number') {
          evalWinrate = firstSideWinrate(rawMove.winratePct, color);
          if (evalWinrate !== null) {
            setEvalFromEngine(curGs, evalWinrate);
          }
        }
        if (!rawMove) {
          rawMove = findBestMove(curGs.board, color, { timeLimitMs: 1500, maxDepth: 2 });
        }
        if (evalWinrate === null) {
          evalWinrate = computeBuiltinWinrate(curGs);
          curGs.lastEval = { firstSideWinrate: evalWinrate, moveCount: curGs.moveHistory.length };
        }
        const norm = normalizeXiangqiMove(rawMove);
        if (norm) {
          sendTo(ws, {
            type: 'hint',
            move: {
              from: { row: norm.fromRow, col: norm.fromCol },
              to: { row: norm.toRow, col: norm.toCol }
            },
            evalWinrate
          });
        } else {
          sendTo(ws, { type: 'hint', move: null, evalWinrate });
        }
      } catch (err) {
        console.error('[xiangqi] AI 提示失败:', err);
        sendTo(ws, { type: 'error', message: 'AI 提示失败' });
      } finally {
        player._hintInFlight = false;
      }
    })().catch((err) => console.error('[xiangqi] AI 提示异常:', err.message));
  }

  function handleResign(ws) {
    if (!ws.roomId) return sendTo(ws, { type: 'error', message: '未进入房间' });
    const room = rooms[ws.roomId];
    if (!room || room.status !== 'playing' || !room.gameState) {
      return sendTo(ws, { type: 'error', message: '对局未进行中' });
    }

    const gs = room.gameState;
    if (gs.winner) return;

    const idx = findPlayerIndex(room, ws);
    if (idx === -1) {
      return sendTo(ws, { type: 'error', message: '未在房间中' });
    }

    // 认输：对方获胜
    const loser = room.players[idx];
    const opponentIdx = 1 - idx;
    const opponent = room.players[opponentIdx];
    if (!opponent) return;
    const opponentColor = stoneColorOfIndex(room, opponentIdx);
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

    gs.winner = opponentColor;
    clearTurnTimer(room);
    clearRoomDisconnectTimers(room);
    resetDrawState(room);
    const matchId = recordBoardMatch(userStore, { game: GAME, room, winnerName, scoreChanges, reason: 'resign' });

    room.lastFinishedState = {
      winner: winnerName,
      winnerColor: opponentColor,
      reason: 'resign',
      matchId,
      gameState: buildPublicGameState(room)
    };

    const endPayload = {
      type: 'gameEnd',
      winner: winnerName,
      winnerColor: opponentColor,
      reason: 'resign',
      matchId,
      gameState: buildPublicGameState(room)
    };
    broadcastToRoom(ws.roomId, endPayload);

    room.status = 'waiting';
    room.gameState = null;
    room.players.forEach(p => { p.ready = !!p.isBot; });
    broadcastToRoom(ws.roomId, { type: 'readyUpdate', roomInfo: getRoomInfo(ws.roomId) });
  }

  function scheduleBotMove(roomId) {
    const room = rooms[roomId];
    if (!room || room.status !== 'playing' || !room.gameState || room.gameState.winner) return;
    const idx = room.gameState.currentTurnIndex;
    const player = room.players[idx];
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
          // 尝试使用 Pikafish 引擎，不可用时回退内置 AI
          let move = await pikafish.findBestMove(expectedGs.board, expectedGs.currentColor);
          const cur = rooms[roomId];
          if (isStale(cur)) return;
          const gs = cur.gameState;
          if (move && typeof move.winratePct === 'number') {
            const evalWinrate = firstSideWinrate(move.winratePct, gs.currentColor);
            if (evalWinrate !== null) {
              setEvalFromEngine(gs, evalWinrate);
            }
          }
          if (!move) {
            move = findBestMove(gs.board, gs.currentColor, {
              timeLimitMs: 3000,
              maxDepth: 3
            });
          }

          const norm = normalizeXiangqiMove(move);
          if (!norm) return;
          handleMove(player.ws, norm);
        } catch (e) {
          const cur = rooms[roomId];
          if (isStale(cur)) return;
          console.error('[xiangqi] 机器人落子失败', e.message, e.stack);
        }
      })().catch((err) => console.error('[xiangqi] 机器人落子异常:', err.message));
    }, 50);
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

    const positions = ['red', 'black'];
    const used = room.players.map(p => p.position);
    let position;
    const preferred = msg.position;
    if (preferred === 'red' || preferred === 'black') {
      if (used.includes(preferred)) {
        return sendTo(ws, {
          type: 'error',
          message: preferred === 'red' ? '红方席位已被占用' : '黑方席位已被占用'
        });
      }
      position = preferred;
    } else {
      position = positions.find(p => !used.includes(p)) || 'red';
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
      roomId,
      position,
      playerName: name,
      roomInfo: getRoomInfo(roomId)
    });
    broadcastToRoom(roomId, {
      type: 'playerJoined',
      playerName: name,
      position,
      roomInfo: getRoomInfo(roomId)
    }, ws);
    broadcastRoomList();
  }

  const {
    replyRoomPresence,
    handleLeaveRoom,
    handleAddBotToSeat,
    handleRemoveBot,
    handleReady,
    handleSimpleRematch,
    handleIdentify,
    resetTurnTimer,
    dismissPendingDrawOnMove,
    handleOfferDraw,
    handleRespondDraw
  } = createBoardHandlers({
    auth,
    positions: ['red', 'black'],
    buildPublicGameState,
    startGame,
    botStartDelayMs: 500,
    stoneColorOfIndex
  });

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
      case 'makeMove': return handleMove(ws, msg);
      case 'requestHint': return handleHint(ws);
      case 'resign': return handleResign(ws);
      case 'offerDraw': return handleOfferDraw(ws);
      case 'respondDraw': return handleRespondDraw(ws, msg);
      case 'rematch': return handleSimpleRematch(ws);
      case 'chat': return handleBoardChat(ws, msg);
    }
  }

  setupWebSocket({ handleMessage, handleLeaveRoom });

  const pikafishStatus = pikafish.getStatus();
  if (pikafishStatus.ok) {
    console.log(`[xiangqi] Pikafish 引擎已启用: ${pikafishStatus.path}`);
  } else {
    console.log('[xiangqi] Pikafish 未找到，机器人使用内置 JS AI（见 app/engines/pikafish/README.md）');
  }

  return { name: 'xiangqi', wss, rooms, getAllRooms, checkReconnect, createInviteRoom: findOrCreateEmptyRoom };
}

module.exports = { attach };
