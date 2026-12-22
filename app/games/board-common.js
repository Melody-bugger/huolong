/**
 * 棋类游戏（五子棋 / 中国象棋 / 围棋）后端公共底座
 * 统一封装：页面鉴权与静态挂载、房间容器、WS 广播、心跳与断线重连处理
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const { createStaticOptions, checkWsRateLimit } = require('../shared');

const BOARD_TURN_TIMEOUT_PRESETS = [30, 60, 120, 0];

function countConnectedHumans(room) {
  if (!room || !room.players) return 0;
  return room.players.filter(p =>
    p && !p.isBot && !p._disconnectPending &&
    p.ws && p.ws.readyState === WebSocket.OPEN
  ).length;
}

function markDisconnectPending(player) {
  if (player) player._disconnectPending = true;
}

function clearDisconnectPending(player) {
  if (!player) return;
  delete player._disconnectPending;
  if (player._trusteeInterval) {
    clearInterval(player._trusteeInterval);
    delete player._trusteeInterval;
  }
}

function shouldApplyDisconnectScore(players, penalizedPlayer) {
  if (!penalizedPlayer) return true;
  const others = (players || []).filter(p => {
    if (!p) return false;
    if (penalizedPlayer.playerId && p.playerId === penalizedPlayer.playerId) return false;
    if (penalizedPlayer.name && p.name === penalizedPlayer.name) return false;
    return true;
  });
  if (others.length === 0) return false;
  return !others.every(p => p.isBot);
}

function mountBoardGameStatic(app, { game, auth, publicDir, rulesFile }) {
  const prefix = `/${game}`;

  app.use((req, res, next) => {
    const p = (req.path || '').toLowerCase();
    if (!p.startsWith(prefix)) return next();
    if (p.endsWith('.js') || p.endsWith('.css') || p.endsWith('.png') || p.endsWith('.svg')) return next();
    if (!p.endsWith('.html')) return next();

    const sess = auth.getSession(req);
    const base = path.basename(p);
    const target = base === 'index.html' ? 'home' : base === 'room.html' ? 'room' : 'game';
    if (!auth.validateRoomAccess(req, sess, { htmlName: base, target, game })) {
      return res.redirect('/login.html');
    }
    return next();
  });

  app.use(prefix, express.static(publicDir, createStaticOptions('1h')));

  app.get(`${prefix}/rules.md`, (req, res) => {
    if (fs.existsSync(rulesFile)) {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      return res.sendFile(rulesFile);
    }
    res.status(404).send('规则文件不存在');
  });
}

function parseTurnTimeoutEnv(envKey, defaultSec) {
  const raw = process.env[envKey];
  if (raw === undefined || raw === null || String(raw).trim() === '') return defaultSec;
  const n = parseInt(String(raw).trim(), 10);
  return Number.isFinite(n) && n >= 0 ? n : defaultSec;
}

function createBoardRoomInfra({
  game,
  maxRooms = 10,
  userStore,
  antiCheat = null,
  disconnectGraceMs = 60000,
  fastDisconnectGraceMs = 5000,
  turnTimeoutSec: defaultTurnTimeoutSec = 0,
  minDrawMoves = 10
}) {
  const baseRooms = maxRooms;
  const maxDynamicRooms = Math.max(baseRooms, Math.min(200, Number(process.env.BOARD_MAX_ROOMS) || 100));
  const rooms = {};
  for (let i = 1; i <= baseRooms; i++) {
    rooms[i] = { id: i, players: [], status: 'waiting', gameState: null, turnTimeoutSec: defaultTurnTimeoutSec };
  }

  function ensureDynamicRoomCapacity() {
    const list = Object.values(rooms);
    const hasEmpty = list.some(r => r && r.status === 'waiting' && r.players.length === 0);
    if (hasEmpty) return;
    for (let id = baseRooms + 1; id <= maxDynamicRooms; id++) {
      if (!rooms[id]) {
        rooms[id] = { id, players: [], status: 'waiting', gameState: null, turnTimeoutSec: defaultTurnTimeoutSec };
        return;
      }
    }
  }

  function reclaimEmptyDynamicRooms() {
    const ids = Object.keys(rooms).map(Number).filter(id => id > baseRooms).sort((a, b) => b - a);
    const emptyBaseExists = Object.values(rooms).some(r => r && r.id <= baseRooms && r.status === 'waiting' && r.players.length === 0);
    let keptDynamicEmpty = emptyBaseExists ? 1 : 0;
    for (const id of ids) {
      const r = rooms[id];
      if (!r || r.status !== 'waiting' || r.players.length > 0) continue;
      if (keptDynamicEmpty === 0) {
        keptDynamicEmpty = 1;
        continue;
      }
      delete rooms[id];
    }
  }

  const playerRegistry = new Map();
  const disconnectTimers = new Map();
  const wss = new WebSocket.Server({ noServer: true, perMessageDeflate: false });

  function sendTo(ws, msg) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  function createBotWs() {
    return {
      readyState: WebSocket.OPEN,
      send: () => {},
      close: () => {},
      roomId: null,
      playerId: null,
      playerName: null,
      currentPage: 'room'
    };
  }

  const MAX_BOARD_SPECTATORS = 50;
  const PRIVATE_BOARD_TYPES = new Set([
    'drawOfferSent',
    'drawOffered',
    'aiHint',
    'error',
    'moveRejected',
    'roomPresence'
  ]);

  function getRoomInfo(roomId) {
    const r = rooms[roomId];
    return {
      id: r.id,
      status: r.status,
      playerCount: r.players.length,
      turnTimeoutSec: typeof r.turnTimeoutSec === 'number' ? r.turnTimeoutSec : defaultTurnTimeoutSec,
      allowSpectate: true,
      spectatorCount: Array.isArray(r.spectators) ? r.spectators.length : 0,
      players: r.players.map(p => ({
        name: p.name,
        position: p.position,
        playerId: p.playerId,
        isBot: !!p.isBot,
        ready: !!p.ready
      }))
    };
  }

  function getAllRooms() {
    ensureDynamicRoomCapacity();
    return Object.values(rooms)
      .sort((a, b) => a.id - b.id)
      .map(r => getRoomInfo(r.id));
  }

  const LOBBY_BROADCAST_INTERVAL_MS = Math.max(100, Number(process.env.LOBBY_BROADCAST_INTERVAL_MS) || 400);
  let _lobbyBroadcastTimer = null;
  let _lastLobbyBroadcastAt = 0;

  function flushRoomListBroadcast() {
    _lobbyBroadcastTimer = null;
    _lastLobbyBroadcastAt = Date.now();
    const payload = JSON.stringify({ type: 'roomListUpdate', rooms: getAllRooms() });
    wss.clients.forEach(c => {
      if (c.readyState === WebSocket.OPEN && c.currentPage === 'home') {
        try { c.send(payload); } catch (_) {}
      }
    });
  }

  function broadcastRoomList() {
    const now = Date.now();
    const elapsed = now - _lastLobbyBroadcastAt;
    if (elapsed >= LOBBY_BROADCAST_INTERVAL_MS && !_lobbyBroadcastTimer) {
      flushRoomListBroadcast();
      return;
    }
    if (!_lobbyBroadcastTimer) {
      _lobbyBroadcastTimer = setTimeout(flushRoomListBroadcast, Math.max(50, LOBBY_BROADCAST_INTERVAL_MS - elapsed));
      _lobbyBroadcastTimer.unref?.();
    }
  }

  function broadcastToRoom(roomId, msg, excludeWs = null) {
    const room = rooms[roomId];
    if (!room) return;
    room.players.forEach(p => {
      if (p.ws !== excludeWs) sendTo(p.ws, msg);
    });
    if (msg && !PRIVATE_BOARD_TYPES.has(msg.type) && Array.isArray(room.spectators) && room.spectators.length > 0) {
      const text = JSON.stringify(msg);
      room.spectators.forEach(s => {
        if (s && s.ws && s.ws !== excludeWs && s.ws.readyState === WebSocket.OPEN) {
          try { s.ws.send(text); } catch (_) {}
        }
      });
    }
  }

  function clearRoomDisconnectTimers(room) {
    if (!room || !Array.isArray(room.players)) return;
    room.players.forEach(p => {
      if (p && p.playerId) {
        const t = disconnectTimers.get(p.playerId);
        if (t) {
          clearTimeout(t);
          disconnectTimers.delete(p.playerId);
        }
      }
      clearDisconnectPending(p);
    });
  }

  function clearTurnTimer(room) {
    if (!room) return;
    if (room._turnTimer) {
      clearTimeout(room._turnTimer);
      room._turnTimer = null;
    }
    if (room.gameState) {
      room.gameState.turnTimeoutSec = 0;
      room.gameState.turnDeadlineAt = null;
    }
  }

  function clearDrawOffer(room) {
    if (!room) return;
    if (room.pendingDrawOffer && room.pendingDrawOffer.timer) {
      clearTimeout(room.pendingDrawOffer.timer);
    }
    room.pendingDrawOffer = null;
  }

  function resetDrawState(room) {
    clearDrawOffer(room);
    if (room) {
      room._drawOfferCounts = {};
      room._drawOfferCooldownUntil = {};
    }
  }

  function clearAllBotsIfRoomHasNoHumans(room, roomId) {
    if (!room || roomId == null) return;
    const humans = room.players.filter(p => p && !p.isBot);
    if (humans.length > 0) return;
    if (!room.players.length) return;

    clearTurnTimer(room);
    resetDrawState(room);
    try {
      room.players.forEach(p => {
        if (p.playerId) playerRegistry.set(p.playerId, { name: p.name, roomId: null, position: null });
        if (p.ws) {
          p.ws.roomId = null;
          p.ws.position = null;
        }
      });
    } catch (_) {}

    room.players = [];
    room.status = 'waiting';
    room.gameState = null;
    room.turnTimeoutSec = defaultTurnTimeoutSec;
    try {
      delete room._allDisconnectedCleared;
      delete room._botOnlyReconnectPending;
    } catch (_) {}
  }

  function handleSetTimeControl(ws, msg) {
    if (!ws || !ws.roomId) return sendTo(ws, { type: 'error', message: '未进入房间' });
    const room = rooms[ws.roomId];
    if (!room) return sendTo(ws, { type: 'error', message: '房间不存在' });
    if (room.status !== 'waiting') {
      return sendTo(ws, { type: 'error', message: '对局开始后不可修改限时' });
    }
    const isSeated = !ws.isSpectator && Array.isArray(room.players) && room.players.some(p =>
      p && !p.isBot && (p.ws === ws || (ws.playerId && p.playerId && p.playerId === ws.playerId))
    );
    if (!isSeated) {
      return sendTo(ws, { type: 'error', message: '仅房间内玩家可修改限时' });
    }
    const sec = Number(msg && msg.turnTimeoutSec);
    if (!BOARD_TURN_TIMEOUT_PRESETS.includes(sec) && sec !== defaultTurnTimeoutSec) {
      return sendTo(ws, { type: 'error', message: '无效的限时选项' });
    }
    room.turnTimeoutSec = sec;
    broadcastToRoom(ws.roomId, { type: 'roomUpdate', roomInfo: getRoomInfo(ws.roomId) });
    broadcastRoomList();
    return true;
  }

  function checkReconnect(username) {
    const uname = String(username || '').trim();
    if (!uname) return { canReconnect: false };
    for (const info of playerRegistry.values()) {
      if (info.name === uname && info.roomId != null) {
        const room = rooms[info.roomId];
        if (!room) continue;
        const player = room.players.find(p => p.name === uname && !p.isBot);
        if (!player) continue;
        return {
          canReconnect: true,
          roomId: info.roomId,
          target: room.status === 'playing' ? 'game' : 'room',
          status: room.status
        };
      }
    }
    return { canReconnect: false };
  }

  function handleBoardChat(ws, msg) {
    if (!ws) return;
    // 兼容棋手（ws.roomId）与观战者（ws.spectateRoomId）
    const roomId = ws.spectateRoomId || ws.roomId;
    if (!roomId) return;
    const room = rooms[roomId];
    if (!room) return;
    const text = String((msg && msg.message) || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80);
    if (!text) return;
    const now = Date.now();
    if (ws._lastBoardChatAt && (now - ws._lastBoardChatAt) < 1000) {
      return sendTo(ws, { type: 'chatError', message: '发言过快，请稍后再试' });
    }
    ws._lastBoardChatAt = now;
    const isSpectator = !!ws.isSpectator;
    const entry = {
      type: 'chat',
      playerName: ws.playerName || '匿名',
      role: isSpectator ? 'spectator' : 'player',
      message: text,
      ts: now
    };
    if (!Array.isArray(room.chatHistory)) room.chatHistory = [];
    room.chatHistory.push(entry);
    while (room.chatHistory.length > 30) room.chatHistory.shift();
    broadcastToRoom(roomId, entry);
  }

  function resetRoomPlayers(r) {
    if (r._startTimer) {
      clearTimeout(r._startTimer);
      r._startTimer = null;
    }
    clearTurnTimer(r);
    resetDrawState(r);
    r.chatHistory = [];
    r.players.forEach(p => {
      if (p.playerId) playerRegistry.set(p.playerId, { name: p.name, roomId: null, position: null });
      if (p.ws) {
        p.ws.roomId = null;
        p.ws.position = null;
        p.ws.currentPage = 'home';
      }
    });
    r.players = [];
    r.status = 'waiting';
    r.gameState = null;
    r.turnTimeoutSec = defaultTurnTimeoutSec;
    try {
      delete r._allDisconnectedCleared;
      delete r._botOnlyReconnectPending;
    } catch (_) {}
    reclaimEmptyDynamicRooms();
  }

  function leaveBoardSpectate(ws) {
    const rid = ws && ws.spectateRoomId;
    if (!rid || !rooms[rid]) return;
    const room = rooms[rid];
    if (Array.isArray(room.spectators)) {
      const before = room.spectators.length;
      room.spectators = room.spectators.filter(s => s && s.ws !== ws);
      if (room.spectators.length !== before) {
        broadcastToRoom(rid, { type: 'spectatorCount', count: room.spectators.length });
        broadcastRoomList();
      }
    }
    ws.isSpectator = false;
    ws.spectateRoomId = null;
    ws.roomId = null;
  }

  function handleBoardSpectate(ws, msg) {
    const roomId = parseInt(msg && msg.roomId, 10);
    const room = rooms[roomId];
    if (!room) return sendTo(ws, { type: 'error', message: '房间不存在' });
    if (room.status !== 'playing' || !room.gameState) {
      return sendTo(ws, { type: 'error', message: '当前房间未在对局中，无法观战' });
    }
    if (!Array.isArray(room.spectators)) room.spectators = [];
    const existing = room.spectators.find(s => s && s.ws === ws);
    if (!existing && room.spectators.length >= MAX_BOARD_SPECTATORS) {
      return sendTo(ws, { type: 'error', message: `观战席已满（${MAX_BOARD_SPECTATORS}人）` });
    }
    if (!existing) {
      room.spectators.push({ ws, name: ws.playerName || '观众' });
    }
    ws.isSpectator = true;
    ws.spectateRoomId = roomId;
    ws.roomId = roomId;
    ws.currentPage = 'game';
    const gs = room.gameState;
    const publicState = {
      isSpectator: true,
      board: gs.board,
      currentColor: gs.currentColor,
      currentTurn: gs.currentTurn,
      moveCount: Array.isArray(gs.moveHistory) ? gs.moveHistory.length : (gs.moveCount || 0),
      lastMove: gs.lastMove || null,
      captures: gs.captures || null,
      players: room.players.map(p => ({ name: p.name, position: p.position, isBot: !!p.isBot })),
      turnTimeoutSec: gs.turnTimeoutSec || 0,
      turnDeadlineAt: gs.turnDeadlineAt || null,
      elapsedMs: gs.elapsedMs || null,
      turnStartedAt: gs.turnStartedAt || null,
      lastEval: gs.lastEval || null,
      spectatorCount: room.spectators.length,
      moveHistory: Array.isArray(gs.moveHistory) ? gs.moveHistory : [],
      chatHistory: Array.isArray(room.chatHistory) ? room.chatHistory.slice(-30) : []
    };
    sendTo(ws, {
      type: 'spectating',
      roomId,
      roomInfo: getRoomInfo(roomId),
      gameState: publicState
    });
    broadcastToRoom(roomId, { type: 'spectatorCount', count: room.spectators.length });
    broadcastRoomList();
  }

  function setupWebSocket({ handleMessage, handleLeaveRoom }) {
    function handleDisconnect(ws) {
      if (ws && ws.isSpectator) {
        leaveBoardSpectate(ws);
        return;
      }
      const playerId = ws.playerId;
      const roomId = ws.roomId;
      if (!playerId || !roomId) {
        handleLeaveRoom(ws);
        return;
      }

      let fastClose = false;
      const room = rooms[roomId];
      if (room) {
        const player = room.players.find(p => p.playerId === playerId);
        if (player) {
          markDisconnectPending(player);
          broadcastToRoom(roomId, {
            type: 'playerDisconnected',
            playerName: player.name,
            position: player.position
          }, ws);

          const hasBots = room.players.some(p => p && p.isBot);
          const humanCount = room.players.filter(p => p && !p.isBot).length;
          const connectedHumanCount = countConnectedHumans(room);

          if (!player.isBot && connectedHumanCount === 0) {
            fastClose = true;
          }

          if (hasBots && !player.isBot && humanCount === 1) {
            room._botOnlyReconnectPending = {
              playerId,
              cleared: false,
              createdAt: Date.now()
            };
          }
        }
      }

      const graceMs = fastClose ? fastDisconnectGraceMs : disconnectGraceMs;
      const timer = setTimeout(() => {
        disconnectTimers.delete(playerId);
        const r = rooms[roomId];
        if (!r) return;

        const player = r.players.find(p => p.playerId === playerId);
        if (!player) return;

        const connectedHumanCount = countConnectedHumans(r);
        const shouldCloseNow = fastClose && connectedHumanCount === 0 && !player.isBot;
        if (shouldCloseNow) {
          try {
            if (r._allDisconnectedCleared) return;
            r._allDisconnectedCleared = true;

            if (r.status === 'playing') {
              const humanPlayers = r.players.filter(p => p && !p.isBot && p.name);
              const n = humanPlayers.length;
              if (n > 0) {
                const delta = -300 + 100 * (n - 1);
                humanPlayers.forEach(p => userStore.adjustUserScore(p.name, delta));
              }
            }

            broadcastToRoom(roomId, {
              type: 'forceReturnLobby',
              message: '桌子内所有玩家已断开连接，房间已关闭'
            });

            resetRoomPlayers(r);
            broadcastRoomList();
          } catch (e) {
            console.error(`[${game}] 全员断线关闭房间失败`, { roomId, error: e.message });
          }
          return;
        }

        if (!player._disconnectPending && player.ws && player.ws.readyState === WebSocket.OPEN) return;

        if (r.status === 'playing') {
          try {
            if (shouldApplyDisconnectScore(r.players, player)) {
              r.players.forEach(p => {
                if (!p || !p.name || p.isBot) return;
                if (p.playerId === playerId || p.name === player.name) {
                  userStore.adjustUserScore(p.name, -300);
                } else {
                  userStore.adjustUserScore(p.name, 100);
                }
              });
            }
          } catch (e) {
            console.error(`[${game}] 断线超时积分处理出错`, { roomId, error: e.message });
          }

          broadcastToRoom(roomId, {
            type: 'forceReturnLobby',
            message: `${player.name} 掉线超时未重连，所有玩家返回大厅`
          });
          resetRoomPlayers(r);
          broadcastRoomList();
        } else {
          try {
            handleLeaveRoom(ws);
          } catch (e) {
            console.error(`[${game}] 断线超时移除玩家失败`, { roomId, error: e.message });
          }
        }
      }, graceMs);

      disconnectTimers.set(playerId, timer);
    }

    wss.on('connection', (ws, req) => {
      ws._req = req;
      ws.currentPage = 'home';
      ws.isAlive = true;
      ws.on('pong', () => { ws.isAlive = true; });
      ws.on('message', raw => {
        if (!checkWsRateLimit(ws)) {
          antiCheat?.recordViolation({ username: ws.playerName, game, type: 'ws_rate_limit', detail: `${game} WS 高频发包` });
          return sendTo(ws, { type: 'error', message: '操作过于频繁，请稍后再试' });
        }
        try {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.type === 'clientPing' && ws._authTouch) ws._authTouch(ws);
          if (parsed && parsed.type === 'spectateRoom') {
            if (!ws.playerName) {
              return sendTo(ws, { type: 'error', message: '请先登录并完成身份认证后再观战' });
            }
            return handleBoardSpectate(ws, parsed);
          }
          if (parsed && parsed.type === 'leaveSpectate') {
            return leaveBoardSpectate(ws);
          }
          if (ws.isSpectator && parsed && !['identify', 'setPage', 'getRooms', 'clientPing', 'chat', 'requestAnalysis'].includes(parsed.type)) {
            return sendTo(ws, { type: 'error', message: '观战模式下不可执行对局操作' });
          }
          handleMessage(ws, parsed);
        }
        catch (e) { console.error(`[${game}] WS 错误`, { error: e.message }); }
      });
      ws.on('close', () => handleDisconnect(ws));
      sendTo(ws, { type: 'connected', rooms: getAllRooms() });
    });

    const heartbeat = setInterval(() => {
      wss.clients.forEach(ws => {
        if (!ws.isAlive) return ws.terminate();
        ws.isAlive = false;
        ws.ping();
      });
    }, 30000);
    wss.on('close', () => clearInterval(heartbeat));

    return { handleDisconnect };
  }

  function createBoardHandlers({
    auth,
    positions,
    buildPublicGameState,
    startGame,
    botStartDelayMs = 500,
    onPlayerLeft = null,
    stoneColorOfIndex = null,
    onGameEnded = null
  }) {
    let botSeq = 1;

    function isHumanVsHuman(room) {
      return !!(room && Array.isArray(room.players) && room.players.length === 2 && room.players.every(p => p && !p.isBot));
    }

    function scheduleBoardStart(roomId, room, delay) {
      if (!roomId || !room) return;
      if (room._startTimer) return;
      const timer = setTimeout(() => {
        if (room._startTimer === timer) room._startTimer = null;
        const r = rooms[roomId];
        if (!r) return;
        if (r.status === 'playing' && r.gameState) return;
        if (r.players.length === 2 && r.players.every(p => p.ready)) {
          startGame(roomId);
        }
      }, delay);
      room._startTimer = timer;
    }

    function resetTurnTimer(roomId) {
      const room = rooms[roomId];
      if (!room) return;
      if (room._turnTimer) {
        clearTimeout(room._turnTimer);
        room._turnTimer = null;
      }
      const gs = room.gameState;
      if (!gs || room.status !== 'playing' || gs.winner !== null) return;

      const timeoutSec = typeof room.turnTimeoutSec === 'number' ? room.turnTimeoutSec : defaultTurnTimeoutSec;
      const sec = Math.max(0, Number(timeoutSec) || 0);
      if (sec <= 0 || !isHumanVsHuman(room)) {
        gs.turnTimeoutSec = 0;
        gs.turnDeadlineAt = null;
        broadcastToRoom(roomId, {
          type: 'turnTimer',
          currentTurnIndex: gs.currentTurnIndex,
          turnTimeoutSec: 0,
          turnDeadlineAt: null
        });
        return;
      }

      const turnIdx = gs.currentTurnIndex;
      const deadlineAt = Date.now() + sec * 1000;
      gs.turnTimeoutSec = sec;
      gs.turnDeadlineAt = deadlineAt;

      broadcastToRoom(roomId, {
        type: 'turnTimer',
        currentTurnIndex: turnIdx,
        turnTimeoutSec: sec,
        turnDeadlineAt: deadlineAt
      });

      room._turnTimer = setTimeout(() => {
        room._turnTimer = null;
        const r = rooms[roomId];
        if (!r || r.status !== 'playing' || !r.gameState || r.gameState.winner !== null) return;
        if (r.gameState.currentTurnIndex !== turnIdx) return;

        // 防与断线宽限期双扣分：超时判负时同步清除该房间所有断线宽限期定时器
        clearRoomDisconnectTimers(r);
        clearDrawOffer(r);

        const loser = r.players[turnIdx];
        const winnerIdx = 1 - turnIdx;
        const winner = r.players[winnerIdx];
        if (!winner) return;

        const winnerColor = typeof stoneColorOfIndex === 'function'
          ? stoneColorOfIndex(r, winnerIdx)
          : (winnerIdx === 0 ? 1 : 2);
        const winnerName = winner.name;
        const scoreChanges = {};
        if (!winner.isBot && winnerName) {
          userStore.adjustUserScore(winnerName, 10);
          scoreChanges[winnerName] = 10;
        }
        if (loser && !loser.isBot && loser.name) {
          userStore.adjustUserScore(loser.name, -10);
          scoreChanges[loser.name] = -10;
        }

        r.gameState.winner = winnerColor;
        r.gameState.turnTimeoutSec = 0;
        r.gameState.turnDeadlineAt = null;
        const matchId = recordBoardMatch(userStore, { game, room: r, winnerName, scoreChanges, reason: 'timeout' });

        const publicState = buildPublicGameState(r);
        const endPayload = {
          type: 'gameEnd',
          winner: winnerName,
          winnerColor,
          reason: 'timeout',
          matchId,
          gameState: publicState
        };
        r.lastFinishedState = {
          winner: winnerName,
          winnerColor,
          reason: 'timeout',
          matchId,
          gameState: publicState
        };
        broadcastToRoom(roomId, endPayload);

        r.status = 'waiting';
        r.gameState = null;
        resetDrawState(r);
        if (typeof onGameEnded === 'function') onGameEnded(r);
        r.players.forEach(p => { p.ready = !!p.isBot; });
        broadcastToRoom(roomId, { type: 'readyUpdate', roomInfo: getRoomInfo(roomId) });
        broadcastRoomList();
      }, sec * 1000);
      room._turnTimer.unref?.();
    }

    function dismissPendingDrawOnMove(room, moverIdx) {
      if (!room || !room.pendingDrawOffer) return;
      const pending = room.pendingDrawOffer;
      if (moverIdx === pending.responderIdx) {
        const fromKey = pending.fromKey;
        clearDrawOffer(room);
        room._drawOfferCooldownUntil = room._drawOfferCooldownUntil || {};
        room._drawOfferCooldownUntil[fromKey] = Date.now() + 30 * 1000;
        broadcastToRoom(room.id, {
          type: 'drawDeclined',
          reason: 'moved',
          message: '对方已落子，求和请求自动取消'
        });
      }
    }

    function handleOfferDraw(ws) {
      if (!ws.roomId) return sendTo(ws, { type: 'error', message: '未进入房间' });
      const room = rooms[ws.roomId];
      if (!room || room.status !== 'playing' || !room.gameState || room.gameState.winner !== null) {
        return sendTo(ws, { type: 'error', message: '对局未进行中' });
      }
      if (!isHumanVsHuman(room)) {
        return sendTo(ws, { type: 'error', message: '仅双人真人对局支持求和' });
      }
      const idx = room.players.findIndex(p =>
        p.ws === ws || (ws.playerId && p.playerId && p.playerId === ws.playerId)
      );
      if (idx === -1) return sendTo(ws, { type: 'error', message: '未在房间中' });

      const moveCount = Array.isArray(room.gameState.moveHistory) ? room.gameState.moveHistory.length : 0;
      if (moveCount < minDrawMoves) {
        return sendTo(ws, { type: 'error', message: `至少对弈满 ${minDrawMoves} 手后才可求和` });
      }

      if (room.pendingDrawOffer) {
        return sendTo(ws, { type: 'error', message: '当前已有待处理的求和请求' });
      }

      const requester = room.players[idx];
      const responderIdx = 1 - idx;
      const responder = room.players[responderIdx];
      if (!requester || !responder) return sendTo(ws, { type: 'error', message: '对手不在房间中' });

      const fromKey = requester.playerId || requester.name;
      room._drawOfferCounts = room._drawOfferCounts || {};
      room._drawOfferCooldownUntil = room._drawOfferCooldownUntil || {};

      const used = room._drawOfferCounts[fromKey] || 0;
      if (used >= 3) {
        return sendTo(ws, { type: 'error', message: '本局求和次数已用完（最多 3 次）' });
      }

      const now = Date.now();
      const cooldownUntil = room._drawOfferCooldownUntil[fromKey] || 0;
      if (cooldownUntil > now) {
        const waitSec = Math.ceil((cooldownUntil - now) / 1000);
        return sendTo(ws, { type: 'error', message: `请 ${waitSec} 秒后再发起求和` });
      }

      room._drawOfferCounts[fromKey] = used + 1;
      const remainChances = Math.max(0, 3 - room._drawOfferCounts[fromKey]);
      const timeoutSec = 15;
      const expiresAt = now + timeoutSec * 1000;
      const rid = ws.roomId;

      const timer = setTimeout(() => {
        const r = rooms[rid];
        if (!r || !r.pendingDrawOffer || r.pendingDrawOffer.expiresAt !== expiresAt) return;
        r.pendingDrawOffer = null;
        r._drawOfferCooldownUntil = r._drawOfferCooldownUntil || {};
        r._drawOfferCooldownUntil[fromKey] = Date.now() + 30 * 1000;
        broadcastToRoom(rid, {
          type: 'drawDeclined',
          reason: 'expired',
          message: '对方未回应，求和请求已超时'
        });
      }, timeoutSec * 1000);
      timer.unref?.();

      room.pendingDrawOffer = {
        fromIdx: idx,
        fromKey,
        fromName: requester.name,
        responderIdx,
        expiresAt,
        timer
      };

      sendTo(ws, {
        type: 'drawOfferSent',
        remainChances,
        expiresAt
      });
      sendTo(responder.ws, {
        type: 'drawOffered',
        fromName: requester.name,
        expiresAt,
        timeoutSec
      });
    }

    function handleRespondDraw(ws, msg) {
      if (!ws.roomId) return sendTo(ws, { type: 'error', message: '未进入房间' });
      const room = rooms[ws.roomId];
      if (!room || !room.pendingDrawOffer) {
        return sendTo(ws, { type: 'error', message: '没有待处理的求和请求' });
      }
      const idx = room.players.findIndex(p =>
        p.ws === ws || (ws.playerId && p.playerId && p.playerId === ws.playerId)
      );
      const pending = room.pendingDrawOffer;
      if (idx === -1 || idx !== pending.responderIdx) {
        return sendTo(ws, { type: 'error', message: '无权处理该求和请求' });
      }

      const accept = msg && msg.accept === true;
      const fromKey = pending.fromKey;
      clearDrawOffer(room);

      if (!accept) {
        room._drawOfferCooldownUntil = room._drawOfferCooldownUntil || {};
        room._drawOfferCooldownUntil[fromKey] = Date.now() + 30 * 1000;
        broadcastToRoom(ws.roomId, {
          type: 'drawDeclined',
          reason: 'rejected',
          message: '对方拒绝了求和请求'
        });
        return;
      }

      if (room.status !== 'playing' || !room.gameState || room.gameState.winner !== null) {
        return sendTo(ws, { type: 'error', message: '对局已结束' });
      }

      clearTurnTimer(room);
      clearRoomDisconnectTimers(room);

      room.gameState.winner = 0;
      const matchId = recordBoardMatch(userStore, { game, room, winnerName: 'draw', scoreChanges: {}, reason: 'draw_agreed' });

      const publicState = buildPublicGameState(room);
      const endPayload = {
        type: 'gameEnd',
        winner: null,
        winnerColor: 0,
        reason: 'draw_agreed',
        matchId,
        gameState: publicState
      };
      room.lastFinishedState = {
        winner: null,
        winnerColor: 0,
        reason: 'draw_agreed',
        matchId,
        gameState: publicState
      };
      broadcastToRoom(ws.roomId, endPayload);

      room.status = 'waiting';
      room.gameState = null;
      resetDrawState(room);
      if (typeof onGameEnded === 'function') onGameEnded(room);
      room.players.forEach(p => { p.ready = !!p.isBot; });
      broadcastToRoom(ws.roomId, { type: 'readyUpdate', roomInfo: getRoomInfo(ws.roomId) });
      broadcastRoomList();
    }

    function replyRoomPresence(ws, roomId, player, room) {
      ws.roomId = roomId;
      ws.position = player.position;
      ws.playerName = player.name;
      player.ws = ws;
      clearDisconnectPending(player);

      if (room.status === 'playing' && room.gameState) {
        ws.currentPage = 'game';
        return sendTo(ws, {
          type: 'reconnected',
          roomInfo: getRoomInfo(roomId),
          position: player.position,
          gameState: buildPublicGameState(room)
        });
      }

      ws.currentPage = 'room';
      return sendTo(ws, {
        type: 'joinedRoom',
        roomId,
        position: player.position,
        playerName: player.name,
        roomInfo: getRoomInfo(roomId),
        finishedState: room.status === 'waiting' && room.lastFinishedState ? room.lastFinishedState : null
      });
    }

    function handleLeaveRoom(ws) {
      if (!ws.roomId) return;
      const room = rooms[ws.roomId];
      if (!room) return;
      const rid = ws.roomId;
      const prevPlayers = room.players.slice();

      const idx = room.players.findIndex(p => {
        if (p.ws === ws) return true;
        if (ws.playerId && p.playerId && p.playerId === ws.playerId) return true;
        return false;
      });
      if (idx !== -1) {
        const [player] = room.players.splice(idx, 1);
        if (onPlayerLeft) onPlayerLeft(room, player);

        if (room.status === 'playing' && room.players.length < 2) {
          clearTurnTimer(room);
          resetDrawState(room);
          try {
            if (player && player.name) {
              prevPlayers.forEach(p => {
                if (!p || !p.name || p.isBot) return;
                if (p.name === player.name) {
                  userStore.adjustUserScore(p.name, -300);
                } else {
                  userStore.adjustUserScore(p.name, 100);
                }
              });
            }
          } catch (e) {
            console.error(`[${game}] 处理逃跑积分时出错`, { roomId: rid, error: e.message });
          }
          room.status = 'waiting';
          room.gameState = null;
          broadcastToRoom(rid, { type: 'gameAborted', message: `${player.name} 已离开，游戏中止` });
        }

        broadcastToRoom(rid, {
          type: 'playerLeft',
          playerName: player.name,
          position: player.position,
          roomInfo: getRoomInfo(rid)
        });
      }

      clearAllBotsIfRoomHasNoHumans(room, rid);
      reclaimEmptyDynamicRooms();

      if (ws.playerId) playerRegistry.set(ws.playerId, { name: ws.playerName, roomId: null, position: null });
      ws.roomId = null;
      ws.position = null;
      ws.currentPage = 'home';
      broadcastRoomList();
    }

    function requireBoardBotVip(ws) {
      const sess = auth.requireWsSession(ws);
      if (!sess) {
        sendTo(ws, { type: 'error', message: '未登录，请重新登录' });
        return false;
      }
      if (!userStore.userIsVip(sess.username)) {
        sendTo(ws, { type: 'error', message: '仅 VIP 用户可使用棋类机器人' });
        return false;
      }
      return true;
    }

    function handleAddBotToSeat(ws, msg) {
      if (!requireBoardBotVip(ws)) return;
      const room = rooms[ws.roomId];
      if (!room || room.status === 'playing') return;
      const pos = msg.position;
      if (!positions.includes(pos)) return;
      if (room.players.some(p => p.position === pos)) return;
      if (room.players.length >= 2) return;

      const botWs = createBotWs();
      const botName = `机器人${botSeq++}`;
      const playerId = `bot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      botWs.playerId = playerId;
      botWs.playerName = botName;
      botWs.roomId = ws.roomId;

      room.players.push({
        name: botName,
        position: pos,
        playerId,
        ws: botWs,
        ready: true,
        isBot: true
      });

      broadcastToRoom(ws.roomId, {
        type: 'playerJoined',
        playerName: botName,
        position: pos,
        roomInfo: getRoomInfo(ws.roomId)
      });
      broadcastRoomList();

      const targetRoomId = ws.roomId;
      if (room.players.length === 2) {
        scheduleBoardStart(targetRoomId, room, botStartDelayMs);
      }
    }

    function handleRemoveBot(ws, msg) {
      if (!requireBoardBotVip(ws)) return;
      const room = rooms[ws.roomId];
      if (!room || room.status === 'playing') return;
      const idx = room.players.findIndex(p => p.position === msg.position && p.isBot);
      if (idx === -1) return;
      const [bot] = room.players.splice(idx, 1);
      broadcastToRoom(ws.roomId, {
        type: 'playerLeft',
        playerName: bot.name,
        position: bot.position,
        roomInfo: getRoomInfo(ws.roomId)
      });
      broadcastRoomList();
    }

    function handleReady(ws, ready) {
      const room = rooms[ws.roomId];
      if (!room) return;
      const p = room.players.find(x => x.ws === ws);
      if (!p || p.isBot) return;
      p.ready = ready;
      broadcastToRoom(ws.roomId, { type: 'readyUpdate', roomInfo: getRoomInfo(ws.roomId) });

      const targetRoomId = ws.roomId;
      if (room.players.length === 2 && room.players.every(x => x.ready)) {
        scheduleBoardStart(targetRoomId, room, 800);
      }
    }

    function handleIdentify(ws, msg) {
      const sess = auth.requireWsSession(ws);
      if (!sess) return sendTo(ws, { type: 'error', message: '未登录，请重新登录' });
      ws._authTouch = auth.touchWsSession;

      const { playerId, roomId } = msg;
      const authName = sess.username;

      let effectivePlayerId = playerId || ws.playerId;
      let existing = effectivePlayerId ? playerRegistry.get(effectivePlayerId) : null;

      if (!existing && authName) {
        for (const [pid, info] of playerRegistry.entries()) {
          if (info && info.name === authName && info.roomId != null) {
            existing = info;
            effectivePlayerId = pid;
            break;
          }
        }
      }

      ws.playerId = effectivePlayerId || playerId || (`p_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      ws.playerName = authName;

      if (ws.playerId) {
        const timer = disconnectTimers.get(ws.playerId);
        if (timer) { clearTimeout(timer); disconnectTimers.delete(ws.playerId); }
      }

      const searchRoomId = roomId != null ? parseInt(roomId, 10) : (existing && existing.roomId);
      if (searchRoomId && rooms[searchRoomId]) {
        const room = rooms[searchRoomId];
        const player = room.players.find(p =>
          p.playerId === ws.playerId || (p.name === authName && !p.isBot)
        );
        if (player) {
          const pending = room._botOnlyReconnectPending;
          const isLobbyReconnectAttempt = roomId === undefined || roomId === null;
          if (pending && !pending.cleared && pending.playerId === player.playerId && isLobbyReconnectAttempt) {
            try {
              broadcastToRoom(searchRoomId, {
                type: 'forceReturnLobby',
                message: `${player.name} 从大厅重连，房间已关闭`
              });
            } catch (_) {}
            resetRoomPlayers(room);
            if (pending) pending.cleared = true;
            broadcastRoomList();
            return;
          }

          player.ws = ws;
          clearDisconnectPending(player);
          ws.roomId = searchRoomId;
          ws.position = player.position;
          ws.playerName = player.name;
          if (!player.playerId && ws.playerId) player.playerId = ws.playerId;
          else if (player.playerId) ws.playerId = player.playerId;
          ws.currentPage = room.status === 'playing' ? 'game' : 'room';

          sendTo(ws, {
            type: 'reconnected',
            roomInfo: getRoomInfo(searchRoomId),
            position: player.position,
            gameState: room.status === 'playing' ? buildPublicGameState(room) : null,
            finishedState: room.status === 'waiting' ? room.lastFinishedState || null : null
          });

          broadcastToRoom(searchRoomId, {
            type: 'playerReconnected',
            playerName: player.name,
            position: player.position
          }, ws);

          playerRegistry.set(ws.playerId, { name: player.name, roomId: searchRoomId, position: player.position });
          if (room._botOnlyReconnectPending && room._botOnlyReconnectPending.playerId === player.playerId) {
            room._botOnlyReconnectPending.cleared = true;
          }
          return;
        }
      }

      const finalId = effectivePlayerId || playerId || (`p_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      ws.playerId = finalId;
      playerRegistry.set(finalId, { name: authName, roomId: null, position: null });
      sendTo(ws, { type: 'identified', rooms: getAllRooms() });
    }

    function handleSimpleRematch(ws) {
      const room = rooms[ws.roomId];
      if (!room || room.status !== 'waiting' || room.gameState) {
        return sendTo(ws, { type: 'error', message: '当前无法再来一局' });
      }
      const p = room.players.find(x => x && !x.isBot && (x.ws === ws || (ws.playerId && x.playerId === ws.playerId)));
      if (!p) return sendTo(ws, { type: 'error', message: '未在房间中' });
      p.ready = true;
      room.players.forEach(x => { if (x && x.isBot) x.ready = true; });
      broadcastToRoom(ws.roomId, { type: 'readyUpdate', roomInfo: getRoomInfo(ws.roomId) });
      if (room.players.length === 2 && room.players.every(x => x.ready)) {
        const rid = ws.roomId;
        setTimeout(() => startGame(rid), 400);
      } else {
        sendTo(ws, { type: 'rematchWaiting', message: '已准备再来一局，等待对手确认...' });
      }
    }

    return {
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
    };
  }

  function findOrCreateEmptyRoom() {
    ensureDynamicRoomCapacity();
    const list = Object.values(rooms).sort((a, b) => a.id - b.id);
    const empty = list.find(r => r && r.status === 'waiting' && r.players.length === 0);
    if (empty) return empty.id;
    for (let id = baseRooms + 1; id <= maxDynamicRooms; id++) {
      if (!rooms[id]) {
        rooms[id] = { id, players: [], status: 'waiting', gameState: null, turnTimeoutSec: defaultTurnTimeoutSec };
        return id;
      }
    }
    return null;
  }

  return {
    rooms,
    playerRegistry,
    disconnectTimers,
    wss,
    sendTo,
    createBotWs,
    getRoomInfo,
    getAllRooms,
    findOrCreateEmptyRoom,
    broadcastRoomList,
    broadcastToRoom,
    handleBoardChat,
    handleSetTimeControl,
    clearAllBotsIfRoomHasNoHumans,
    clearRoomDisconnectTimers,
    clearTurnTimer,
    clearDrawOffer,
    resetDrawState,
    checkReconnect,
    createBoardHandlers,
    setupWebSocket
  };
}

function requireGameSession(req, res, auth, userStore, game) {
  const sess = auth.getSession(req);
  if (!sess) {
    res.status(401).json({ ok: false, message: '未登录' });
    return null;
  }
  if (userStore && typeof userStore.getEnabledGames === 'function' && game) {
    if (!userStore.getEnabledGames().includes(game)) {
      res.status(403).json({ ok: false, message: '该游戏暂未开放' });
      return null;
    }
  }
  return sess;
}

function requireAdminGameSession(req, res, auth, userStore, game) {
  const sess = requireGameSession(req, res, auth, userStore, game);
  if (!sess) return null;
  if (!userStore || typeof userStore.userIsSuperAdmin !== 'function' || !userStore.userIsSuperAdmin(sess.username)) {
    res.status(403).json({ ok: false, message: '仅超级管理员可查看或调整引擎配置' });
    return null;
  }
  return sess;
}

function appendBoardEvalHistory(payload, room) {
  const evalHistory = room && room.gameState && Array.isArray(room.gameState.evalHistory)
    ? room.gameState.evalHistory
    : [];
  if (evalHistory.length > 0) {
    payload.evalHistory = evalHistory.map(e => ({
      moveCount: e && e.moveCount,
      firstSideWinrate: e && e.firstSideWinrate,
      score: e && e.score && typeof e.score === 'object'
        ? { type: e.score.type, value: e.score.value }
        : null
    }));
  }
  return payload;
}

function buildBoardReplayPayload(game, room, reason = '') {
  const history = room && room.gameState && Array.isArray(room.gameState.moveHistory)
    ? room.gameState.moveHistory
    : [];
  if (history.length === 0) return null;
  if (game === 'gomoku') {
    const payload = {
      v: 1,
      boardSize: 15,
      reason: String(reason || ''),
      moves: history.map(m => [m.row, m.col, m.color])
    };
    return appendBoardEvalHistory(payload, room);
  }
  if (game === 'go') {
    const payload = {
      v: 1,
      boardSize: 19,
      komi: 7.5,
      reason: String(reason || ''),
      moves: history.map(m => (m && m.pass ? [-1, -1, m.color] : [m.row, m.col, m.color]))
    };
    const evalHistory = room && room.gameState && Array.isArray(room.gameState.evalHistory)
      ? room.gameState.evalHistory
      : [];
    if (evalHistory.length > 0) {
      payload.evalHistory = evalHistory.map(e => ({
        moveCount: e && e.moveCount,
        firstSideWinrate: e && e.firstSideWinrate,
        scoreLead: e && typeof e.scoreLead === 'number' && Number.isFinite(e.scoreLead) ? e.scoreLead : null
      }));
    }
    return payload;
  }
  if (game === 'xiangqi') {
    const payload = {
      v: 1,
      boardSize: '9x10',
      reason: String(reason || ''),
      moves: history.map(m => [m.fromRow, m.fromCol, m.toRow, m.toCol, m.color])
    };
    return appendBoardEvalHistory(payload, room);
  }
  return null;
}

function recordBoardMatch(userStore, { game, room, winnerName = '', scoreChanges = {}, reason = '' }) {
  if (!userStore || typeof userStore.recordMatch !== 'function' || !room) return null;
  try {
    const moves = buildBoardReplayPayload(game, room, reason);
    const matchId = userStore.recordMatch({
      game,
      roomId: room.id,
      winner: winnerName || '',
      players: (room.players || []).map(p => ({ name: p.name, position: p.position, isBot: !!p.isBot })),
      scoreChanges,
      moves
    });
    if (typeof userStore.checkMatchAchievements === 'function') {
      (room.players || []).forEach(p => {
        if (!p || !p.name || p.isBot) return;
        userStore.checkMatchAchievements(p.name, { game, won: winnerName === p.name });
      });
    }
    return matchId;
  } catch (e) {
    console.error(`[${game}] 写入战绩失败`, { roomId: room.id, error: e.message });
    return null;
  }
}

module.exports = {
  BOARD_TURN_TIMEOUT_PRESETS,
  countConnectedHumans,
  markDisconnectPending,
  clearDisconnectPending,
  shouldApplyDisconnectScore,
  parseTurnTimeoutEnv,
  mountBoardGameStatic,
  createBoardRoomInfra,
  requireGameSession,
  requireAdminGameSession,
  recordBoardMatch
};
