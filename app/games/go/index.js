/**
 * 围棋游戏后端
 * 基于 WebSocket 实时通信，支持人机对战
 */

const path = require('path');
const katago = require('../../engines/katago');
const { createLogger } = require('../../shared/logger');
const log = createLogger('go');
const { createEmptyBoard, isLegalMove, playMove, calculateScore, findBestMove } = require('./ai');
const {
  clearDisconnectPending,
  parseTurnTimeoutEnv,
  mountBoardGameStatic,
  createBoardRoomInfra,
  requireAdminGameSession,
  recordBoardMatch
} = require('../board-common');

const BOARD_SIZE = 19;
const MAX_ROOMS = 10;
const DISCONNECT_GRACE_MS = 60000;
const FAST_DISCONNECT_GRACE_MS = 5000;
const GAME = 'go';
const DEFAULT_TURN_TIMEOUT_SEC = parseTurnTimeoutEnv('GO_TURN_TIMEOUT_SEC', 90);

function attach(app, server, deps) {
  const { auth, users: userStore, security } = deps;
  const antiCheat = security && security.antiCheat;
  const AI_HINT_COOLDOWN_MS = Math.max(0, Number(process.env.AI_HINT_COOLDOWN_MS) || 3000);
  const PUBLIC_DIR = path.join(__dirname, '../../public/go');
  const RULES_FILE = path.join(__dirname, 'rules.md');

  mountBoardGameStatic(app, { game: GAME, auth, publicDir: PUBLIC_DIR, rulesFile: RULES_FILE });

  // KataGo 模型管理 API（仅管理员）
  app.get('/api/go/katago/models', (req, res) => {
    if (!requireAdminGameSession(req, res, auth, userStore, GAME)) return;
    const models = katago.getAvailableModels();
    const current = katago.getCurrentModel();
    res.json({
      ok: true,
      models: models.map(m => ({
        name: m.name,
        label: m.label,
        desc: m.desc
      })),
      current
    });
  });

  app.post('/api/go/katago/model', (req, res) => {
    if (!requireAdminGameSession(req, res, auth, userStore, GAME)) return;
    const { modelName } = req.body || {};
    if (!modelName) {
      return res.json({ ok: false, message: '缺少模型名称' });
    }
    const success = katago.setCurrentModel(modelName);
    if (success) {
      console.log(`[go] 管理员切换 KataGo 模型: ${modelName}`);
      res.json({ ok: true, current: modelName });
    } else {
      res.json({ ok: false, message: '模型不存在' });
    }
  });

  // 获取 KataGo 引擎配置（仅管理员）
  app.get('/api/go/katago/config', (req, res) => {
    if (!requireAdminGameSession(req, res, auth, userStore, GAME)) return;
    const config = katago.getConfig();
    res.json({ ok: true, config });
  });

  app.post('/api/go/katago/config', (req, res) => {
    if (!requireAdminGameSession(req, res, auth, userStore, GAME)) return;
    const { maxVisits, timeoutSec, threads } = req.body || {};
    
    if (!maxVisits || !timeoutSec || !threads) {
      return res.json({ ok: false, message: '缺少配置参数' });
    }
    
    if (maxVisits < 10 || maxVisits > 2000) {
      return res.json({ ok: false, message: '搜索次数必须在 10-2000 之间' });
    }
    if (timeoutSec < 1 || timeoutSec > 60) {
      return res.json({ ok: false, message: '思考时间必须在 1-60 秒之间' });
    }
    if (threads < 1 || threads > 16) {
      return res.json({ ok: false, message: '线程数必须在 1-16 之间' });
    }
    
    const success = katago.updateConfig({ maxVisits, timeoutSec, threads });
    if (success) {
      console.log(`[go] 更新 KataGo 配置: visits=${maxVisits}, timeout=${timeoutSec}秒, threads=${threads}`);
      res.json({ ok: true });
    } else {
      res.json({ ok: false, message: '配置更新失败' });
    }
  });

  // KataGo 状态查询 API（仅管理员）
  app.get('/api/go/katago/status', (req, res) => {
    if (!requireAdminGameSession(req, res, auth, userStore, GAME)) return;
    const isReady = katago.isReady ? katago.isReady() : false;
    res.json({
      ok: true,
      ready: isReady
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
    minDrawMoves: 20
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
      koPoint: gs.koPoint,
      turnTimeoutSec: gs.turnTimeoutSec || 0,
      turnDeadlineAt: gs.turnDeadlineAt || null,
      moveHistory: Array.isArray(gs.moveHistory) ? gs.moveHistory : [],
      elapsedMs: gs.elapsedMs || null,
      turnStartedAt: gs.turnStartedAt || null,
      lastEval: gs.lastEval || null,
      spectatorCount: Array.isArray(room.spectators) ? room.spectators.length : 0,
      chatHistory: Array.isArray(room.chatHistory) ? room.chatHistory.slice(-30) : [],
      captures: gs.captures || { 1: 0, 2: 0 },
      players: room.players.map(p => ({ name: p.name, position: p.position, isBot: !!p.isBot }))
    };
  }

  function firstSideWinrate(evalWinratePct, sideColor) {
    if (typeof evalWinratePct !== 'number' || !Number.isFinite(evalWinratePct)) return null;
    const pct = sideColor === 1 ? evalWinratePct : 100 - evalWinratePct;
    return Math.max(0, Math.min(100, Math.round(pct)));
  }

  function recordEvalHistory(gs, moveCount, firstSideWinrate, scoreLead, sideColor) {
    if (!Array.isArray(gs.evalHistory)) gs.evalHistory = [];
    let blackScoreLead = null;
    if (typeof scoreLead === 'number' && Number.isFinite(scoreLead)) {
      const black = sideColor === 2 ? -scoreLead : scoreLead;
      blackScoreLead = Math.round(black * 10) / 10;
    }
    const entry = {
      moveCount,
      firstSideWinrate: Math.round(firstSideWinrate * 10) / 10,
      scoreLead: blackScoreLead
    };
    const idx = gs.evalHistory.findIndex(e => e && e.moveCount === moveCount);
    if (idx >= 0) {
      gs.evalHistory[idx] = entry;
    } else {
      gs.evalHistory.push(entry);
      gs.evalHistory.sort((a, b) => (a.moveCount || 0) - (b.moveCount || 0));
    }
  }

  function setEvalFromEngine(gs, evalWinrate, scoreLead = null, sideColor = null) {
    if (!gs || evalWinrate === null || evalWinrate === undefined) return;
    if (typeof evalWinrate !== 'number' || !Number.isFinite(evalWinrate)) return;
    const len = Array.isArray(gs.moveHistory) ? gs.moveHistory.length : 0;
    gs.lastEval = { firstSideWinrate: evalWinrate, moveCount: len };
    gs._engineEvalMove = len;
    recordEvalHistory(gs, len, evalWinrate, scoreLead, sideColor);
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

  function startGame(roomId) {
    const room = rooms[roomId];
    if (!room || room.players.length !== 2) return false;
    if (!room.players.every(p => p.ready)) return false;
    if (room.status === 'playing' && room.gameState) return false;

    const board = createEmptyBoard(BOARD_SIZE);
    const blackIdx = room.players.findIndex(p => p.position === 'black');

    room.status = 'playing';
    room.lastFinishedState = null;
    clearTurnTimer(room);
    resetDrawState(room);
    room.gameState = {
      board,
      currentColor: 1, // 黑棋先手
      currentTurnIndex: blackIdx >= 0 ? blackIdx : 0,
      winner: null,
      lastMove: null,
      koPoint: null,
      moveHistory: [],
      consecutivePasses: 0,
      boardSize: BOARD_SIZE,
      elapsedMs: { 1: 0, 2: 0 },
      turnStartedAt: Date.now(),
      captures: { 1: 0, 2: 0 },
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

  function handlePlaceStone(ws, msg, pendingEval = null) {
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
      antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'board_out_of_turn', detail: '围棋非当前回合落子' });
      return sendTo(ws, { type: 'error', message: '还没轮到你' });
    }

    // 处理 PASS
    if (msg.pass) {
      gs.consecutivePasses++;
      gs.lastMove = { pass: true, color: gs.currentColor };
      gs.moveHistory.push({ pass: true, color: gs.currentColor });
      dismissPendingDrawOnMove(room, idx);
      applyMoveEvalAfterMove(gs, pendingEval);

      // 连续两次 PASS 结束对局
      if (gs.consecutivePasses >= 2) {
        endGameByScore(room);
        return;
      }

      const passNow = Date.now();
      const passSpent = Math.max(0, Math.min(passNow - (gs.turnStartedAt || passNow), 3600000));
      gs.elapsedMs[gs.currentColor] = (gs.elapsedMs[gs.currentColor] || 0) + passSpent;
      gs.turnStartedAt = passNow;
      gs.currentTurnIndex = 1 - gs.currentTurnIndex;
      gs.currentColor = stoneColorOfIndex(room, gs.currentTurnIndex);

      broadcastToRoom(ws.roomId, {
        type: 'stonePlaced',
        pass: true,
        color: gs.currentColor === 1 ? 2 : 1, // 发送落子方（刚落子方）
        gameState: buildPublicGameState(room)
      });

      resetTurnTimer(ws.roomId);
      scheduleBotMove(ws.roomId);
      return;
    }

    const row = parseInt(msg.row, 10);
    const col = parseInt(msg.col, 10);

    if (!Number.isFinite(row) || !Number.isFinite(col) ||
        row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) {
      antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'board_illegal_move', detail: '围棋落子坐标越界' });
      return sendTo(ws, { type: 'error', message: '落子位置无效' });
    }

    const color = gs.currentColor;

    // 检查合法性
    if (!isLegalMove(gs.board, row, col, color, gs.lastMove, gs.koPoint)) {
      antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'board_illegal_move', detail: '围棋非法落子/打劫/自杀手' });
      return sendTo(ws, { type: 'error', message: '非法落子' });
    }

    // 执行落子
    const { captured, koPoint } = playMove(gs.board, row, col, color);
    gs.koPoint = koPoint;
    gs.consecutivePasses = 0;
    gs.lastMove = { row, col, color, captured };
    gs.moveHistory.push({ row, col, color, captured });
    if (Array.isArray(captured) && captured.length > 0) {
      gs.captures[color] = (gs.captures[color] || 0) + captured.length;
    }
    dismissPendingDrawOnMove(room, idx);
    applyMoveEvalAfterMove(gs, pendingEval);

    const nowTs = Date.now();
    const spent = Math.max(0, Math.min(nowTs - (gs.turnStartedAt || nowTs), 3600000));
    gs.elapsedMs[color] = (gs.elapsedMs[color] || 0) + spent;
    gs.turnStartedAt = nowTs;
    gs.currentTurnIndex = 1 - gs.currentTurnIndex;
    gs.currentColor = stoneColorOfIndex(room, gs.currentTurnIndex);

    broadcastToRoom(ws.roomId, {
      type: 'stonePlaced',
      row, col, color, captured,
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
      antiCheat?.recordViolation({ username: player.name, game: GAME, type: 'ai_hint_spam', detail: '围棋 AI 提示冷却期内高频请求' });
      return sendTo(ws, { type: 'error', message: 'AI 提示冷却中，请稍后再试' });
    }
    player._lastAiHintAt = now;
    player._hintInFlight = true;

    // 调用 KataGo 引擎获取最佳落子
    try {
      log.debug(`${player.name} 请求 AI 提示`);
      const expectedGs = gs;
      const expectedMoves = Array.isArray(expectedGs.moveHistory) ? expectedGs.moveHistory.length : 0;
      const expectedColor = expectedGs.currentColor;
      const result = await katago.findBestMove(gs.board, gs.currentColor, gs.moveHistory);
      const cur = rooms[ws.roomId];
      if (!cur || cur.status !== 'playing' || !cur.gameState) return;
      const curGs = cur.gameState;
      const curMoves = Array.isArray(curGs.moveHistory) ? curGs.moveHistory.length : 0;
      if (curGs !== expectedGs || curMoves !== expectedMoves || curGs.currentColor !== expectedColor || curGs.winner) return;

      if (!result) {
        // KataGo 不可用，回退内置 AI（不伪造胜率）
        const fallbackMove = findBestMove(curGs.board, curGs.currentColor, curGs.moveHistory, curGs.koPoint);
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
        return sendTo(ws, { type: 'error', message: 'AI 引擎暂时不可用' });
      }

      let evalWinrate = firstSideWinrate(result.winratePct, curGs.currentColor);
      if (evalWinrate !== null) {
        const lead = typeof result.scoreLead === 'number' && Number.isFinite(result.scoreLead) ? result.scoreLead : null;
        setEvalFromEngine(curGs, evalWinrate, lead, curGs.currentColor);
      } else {
        evalWinrate = null;
      }
      sendTo(ws, {
        type: 'aiHint',
        row: result.row,
        col: result.col,
        winRate: null,
        evalWinrate,
        source: 'katago'
      });
    } catch (error) {
      console.error('[go] AI 提示失败:', error);
      sendTo(ws, { type: 'error', message: 'AI 计算失败，请稍后再试' });
    } finally {
      player._hintInFlight = false;
    }
  }

  async function handleRequestAnalysis(ws, _msg) {
    if (!ws.roomId) return sendTo(ws, { type: 'error', message: '未进入房间' });
    const room = rooms[ws.roomId];
    if (!room) return sendTo(ws, { type: 'error', message: '房间不存在' });

    const idx = findPlayerIndex(room, ws);
    const isSpectator = idx === -1;
    const hasBot = Array.isArray(room.players) && room.players.some(p => p && p.isBot);
    if (room.status === 'playing' && !hasBot && !isSpectator) {
      return sendTo(ws, { type: 'error', message: '人人对局进行中暂不开放实时候选点分析' });
    }

    const gs = room.gameState || (room.lastFinishedState && room.lastFinishedState.gameState) || null;
    if (!gs) return sendTo(ws, { type: 'error', message: '对局未进行中' });

    const expectedGs = gs;
    const expectedMoves = Array.isArray(expectedGs.moveHistory) ? expectedGs.moveHistory.length : 0;
    const expectedColor = expectedGs.currentColor === 2 ? 2 : 1;
    const expectedStatus = room.status;
    const expectedWinner = expectedGs.winner || null;

    let rawCandidates = null;
    try {
      if (typeof katago.analyzePosition === 'function') {
        rawCandidates = await katago.analyzePosition(
          expectedGs.board,
          expectedColor,
          expectedGs.moveHistory,
          { maxCandidates: 5, maxTimeMs: 800 }
        );
      }
    } catch (error) {
      console.error('[go] 候选点分析失败:', error && error.message ? error.message : error);
      rawCandidates = null;
    }

    const cur = rooms[ws.roomId];
    if (!cur) return;
    const curGs = cur.gameState || (cur.lastFinishedState && cur.lastFinishedState.gameState) || null;
    const curMoves = curGs && Array.isArray(curGs.moveHistory) ? curGs.moveHistory.length : -1;
    if (
      cur.status !== expectedStatus ||
      curGs !== expectedGs ||
      curMoves !== expectedMoves ||
      (curGs.currentColor === 2 ? 2 : 1) !== expectedColor ||
      (curGs.winner || null) !== expectedWinner
    ) {
      return;
    }

    const toBlackWinratePct = (v) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
      const black = expectedColor === 2 ? 100 - v : v;
      return Math.max(0, Math.min(100, Math.round(black * 10) / 10));
    };
    const toBlackScoreLead = (v) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
      const black = expectedColor === 2 ? -v : v;
      return Math.round(black * 10) / 10;
    };

    if (!Array.isArray(rawCandidates) || rawCandidates.length === 0) {
      return sendTo(ws, {
        type: 'aiAnalysis',
        moveCount: expectedMoves,
        evalWinrate: null,
        scoreLead: null,
        candidates: [],
        source: null
      });
    }

    const candidates = rawCandidates.map(c => ({
      row: c.row,
      col: c.col,
      gtp: c.gtp,
      winratePct: toBlackWinratePct(c.winratePct),
      scoreLead: toBlackScoreLead(c.scoreLead),
      visits: c.visits,
      pv: Array.isArray(c.pv) ? c.pv.slice() : []
    }));

    const evalWinrate = candidates[0].winratePct;
    const scoreLead = candidates[0].scoreLead;

    if (evalWinrate !== null && cur.status === 'playing' && cur.gameState === expectedGs && !expectedGs.winner) {
      setEvalFromEngine(expectedGs, evalWinrate, scoreLead, 1);
    }

    sendTo(ws, {
      type: 'aiAnalysis',
      moveCount: expectedMoves,
      evalWinrate,
      scoreLead,
      candidates,
      source: 'katago'
    });
  }

  function buildGoReplayPayload(room, reason) {
    const gs = room && room.gameState;
    const history = gs && Array.isArray(gs.moveHistory) ? gs.moveHistory : [];
    if (history.length === 0) return null;
    const payload = {
      v: 1,
      boardSize: 19,
      komi: 7.5,
      reason: String(reason || ''),
      moves: history.map(m => (m && m.pass ? [-1, -1, m.color] : [m.row, m.col, m.color]))
    };
    if (Array.isArray(gs.evalHistory) && gs.evalHistory.length > 0) {
      payload.evalHistory = gs.evalHistory.map(e => ({
        moveCount: e.moveCount,
        firstSideWinrate: e.firstSideWinrate,
        scoreLead: e.scoreLead
      }));
    }
    return payload;
  }

  function recordGoMatch(room, { winnerName = '', scoreChanges = {}, reason = '' } = {}) {
    if (!room) return null;
    const gs = room.gameState;
    if (!gs || !Array.isArray(gs.evalHistory) || gs.evalHistory.length === 0) {
      return recordBoardMatch(userStore, { game: GAME, room, winnerName, scoreChanges, reason });
    }
    if (!userStore || typeof userStore.recordMatch !== 'function') return null;
    try {
      const moves = buildGoReplayPayload(room, reason);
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
      console.error('[go] 写入战绩失败', { roomId: room.id, error: e.message });
      return null;
    }
  }

  function endGameByScore(room) {
    const gs = room.gameState;
    const score = calculateScore(gs.board);

    let winner, winnerColor;
    if (score.black > score.white) {
      winnerColor = 1;
      const winnerPlayer = room.players.find(p => p.position === 'black');
      winner = winnerPlayer ? winnerPlayer.name : '黑方';
    } else if (score.white > score.black) {
      winnerColor = 2;
      const winnerPlayer = room.players.find(p => p.position === 'white');
      winner = winnerPlayer ? winnerPlayer.name : '白方';
    } else {
      winnerColor = 0; // 和棋
      winner = null;
    }

    gs.winner = winnerColor;
    gs.score = score;
    clearTurnTimer(room);
    clearRoomDisconnectTimers(room);
    resetDrawState(room);

    const scoreChanges = {};
    if (winner && winnerColor !== 0) {
      const winnerPlayer = room.players.find(p =>
        (winnerColor === 1 && p.position === 'black') ||
        (winnerColor === 2 && p.position === 'white')
      );
      const loser = room.players.find(p => p !== winnerPlayer);

      if (winnerPlayer && !winnerPlayer.isBot) {
        userStore.adjustUserScore(winnerPlayer.name, 10);
        scoreChanges[winnerPlayer.name] = 10;
      }
      if (loser && !loser.isBot) {
        userStore.adjustUserScore(loser.name, -10);
        scoreChanges[loser.name] = -10;
      }
    }
    const matchId = recordGoMatch(room, { winnerName: winner || 'draw', scoreChanges, reason: 'score' });

    room.lastFinishedState = {
      winner,
      winnerColor,
      matchId,
      gameState: buildPublicGameState(room),
      score
    };

    broadcastToRoom(room.id, {
      type: 'gameEnd',
      winner,
      winnerColor,
      matchId,
      score,
      gameState: buildPublicGameState(room)
    });

    room.status = 'waiting';
    room.gameState = null;
    room.players.forEach(p => { p.ready = !!p.isBot; });
    broadcastToRoom(room.id, { type: 'readyUpdate', roomInfo: getRoomInfo(room.id) });
  }

  function scheduleBotMove(roomId) {
    const room = rooms[roomId];
    if (!room || room.status !== 'playing' || !room.gameState || room.gameState.winner) return;
    const idx = room.gameState.currentTurnIndex;
    const player = room.players[idx];
    if (!player || !player.isBot) return;

    // 机器人延迟思考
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
          // 尝试使用 KataGo 引擎
          let move = await katago.findBestMove(expectedGs.board, expectedGs.currentColor, expectedGs.moveHistory);
          const cur = rooms[roomId];
          if (isStale(cur)) return;
          const gs = cur.gameState;
          let pendingEval = null;
          if (move) {
            pendingEval = firstSideWinrate(move.winratePct, gs.currentColor);
            log.debug('机器人落子: KataGo', move);
          } else {
            // 回退到内置 AI
            move = findBestMove(gs.board, gs.currentColor, gs.moveHistory, gs.koPoint);
            log.debug('机器人落子: JS AI', move);
          }

          if (!move) {
            // PASS
            handlePlaceStone(player.ws, { pass: true }, pendingEval);
          } else {
            handlePlaceStone(player.ws, { row: move.row, col: move.col }, pendingEval);
          }
        } catch (e) {
          const cur = rooms[roomId];
          if (isStale(cur)) return;
          console.error('[go] 机器人落子失败', e.message);
        }
      })().catch((e) => console.error('[go] 机器人落子异常', e.message));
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
    positions: ['black', 'white'],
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
      case 'placeStone': return handlePlaceStone(ws, msg);
      case 'requestAiHint': return handleRequestAiHint(ws, msg);
      case 'requestAnalysis': return handleRequestAnalysis(ws, msg);
      case 'rematch': return handleSimpleRematch(ws);
      case 'offerDraw': return handleOfferDraw(ws);
      case 'respondDraw': return handleRespondDraw(ws, msg);
      case 'resign':
        if (ws.roomId) {
          const room = rooms[ws.roomId];
          if (room && room.status === 'playing' && room.gameState && !room.gameState.winner) {
            const idx = findPlayerIndex(room, ws);
            if (idx === -1) break;
            const loser = room.players[idx];
            const opponentIdx = 1 - idx;
            const opponent = room.players[opponentIdx];
            if (!opponent) break;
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
            clearTurnTimer(room);
            clearRoomDisconnectTimers(room);
            resetDrawState(room);
            const matchId = recordGoMatch(room, { winnerName, scoreChanges, reason: 'resign' });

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
            room.players.forEach(p => { p.ready = !!p.isBot; });
            broadcastToRoom(ws.roomId, { type: 'readyUpdate', roomInfo: getRoomInfo(ws.roomId) });
          }
        }
        break;
      case 'chat': return handleBoardChat(ws, msg);
    }
  }

  setupWebSocket({ handleMessage, handleLeaveRoom });

  const katagoStatus = katago.getStatus();
  if (katagoStatus.ok) {
    console.log(`[go] KataGo 引擎已启用: ${katagoStatus.path}`);
  } else {
    console.log('[go] KataGo 未找到，机器人使用内置 JS AI（见 app/engines/katago/README.md）');
  }

  return { name: 'go', wss, rooms, getAllRooms, checkReconnect, createInviteRoom: findOrCreateEmptyRoom };
}

module.exports = { attach };
