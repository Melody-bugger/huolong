const WebSocket = require('ws');
const { monitorEventLoopDelay } = require('perf_hooks');
const { createStaticOptions, checkWsRateLimit } = require('../../shared');
const {
  countConnectedHumans,
  markDisconnectPending,
  clearDisconnectPending,
  shouldApplyDisconnectScore
} = require('../board-common');
const {
  SUITS,
  SUIT_NAMES,
  BOT_DEAL_WEIGHT,
  getPartnerIndex,
  getTeamOfPlayer,
  getNextPlayerBySeat,
  createDeck,
  shuffle,
  drawWeightedCardFromDeck: drawWeightedCardFromDeckBase,
  isMainCard,
  getSuitForNthJoker,
  countBigJokersInHand,
  takeBigJokersFromHand,
  bottomCardsClientPayload,
  pickCardsFromBottomForJokerClaim
} = require('./rules');
const { getAutoBuryCards, getAutoPlayCards, getHintCards, shouldBotDeclareJoker, getAutoJokerClaimCount } = require('./bot');
const { registerHuolongRoutes } = require('./routes');
const { createSettlementHandlers } = require('./settlement');
const replayStore = require('./replay-store');

// 2v2 快捷短语/表情白名单（防止任意文本注入）
const QUICK_CHAT_PHRASES = {
  '1': '快点出牌吧 ⏱️',
  '2': '队友给力！👍',
  '3': '打得好！👏',
  '4': '没主了，靠你了 🙏',
  '5': '有大牌，放心冲 💪',
  '6': '这把稳了 😎',
  '7': '手气太差了 😅',
  '8': '不好意思，打错了 🙈',
  '9': '合作愉快！🤝',
  '10': '哈哈哈哈 😂'
};

function getWsClientIp(req) {
  if (!req) return 'unknown';
  const trustProxy = process.env.TRUST_PROXY === '1' || process.env.NODE_ENV === 'production';
  if (trustProxy && req.headers && req.headers['x-forwarded-for']) {
    const first = String(req.headers['x-forwarded-for']).split(',')[0].trim();
    if (first) return first;
  }
  return String((req.socket && req.socket.remoteAddress) || 'unknown');
}

function attach(app, server, deps) {
const { auth, users: userStore, security } = deps;
const antiCheat = security && security.antiCheat;
const { normalizeDealWeight, normalizeTheme, normalizeCardStyle } = userStore;
const GAME = 'huolong';
const wss = new WebSocket.Server({ noServer: true, perMessageDeflate: false });
const drawWeightedCardFromDeck = (deck, playerWeight, trumpSuit, currentLevel) =>
  drawWeightedCardFromDeckBase(deck, playerWeight, trumpSuit, currentLevel, normalizeDealWeight);

// JSON 解析由根 server 处理；HTTP 路由与静态资源见 ./routes.js

// ===================== 牌的定义与发牌权重（纯规则已拆至 ./rules.js） =====================

function getDealWeightForUsername(username) {
  const uname = String(username || '').trim();
  if (!uname) return 1;
  try {
    const { users, user } = userStore.findUserByName(uname);
    if (!user) return 1;
    userStore.ensureUserPrefs(user, users);
    return normalizeDealWeight(user.dealWeight);
  } catch (_) {
    return 1;
  }
}

// 将房间玩家绑定到 users.json 中的账号，并同步 dealWeight（发牌权重）
function bindPlayerAccount(player, ws) {
  if (!player || player.isBot) {
    if (player) {
      player.accountUsername = null;
      player.dealWeight = BOT_DEAL_WEIGHT;
    }
    return;
  }
  const candidate = String(
    player.accountUsername || (ws && ws.playerName) || player.name || ''
  ).trim();
  const { user } = userStore.findUserByName(candidate);
  if (user) {
    player.accountUsername = user.username;
    player.dealWeight = getDealWeightForUsername(user.username);
    player.accountScore = typeof user.score === 'number' ? user.score : 0;
  } else {
    player.accountUsername = null;
    player.dealWeight = BOT_DEAL_WEIGHT;
    player.accountScore = 0;
  }
}

function getPlayerAccountScore(player) {
  if (!player || player.isBot) return null;
  const uname = String(player.accountUsername || player.name || '').trim();
  if (!uname) return 0;
  const { user } = userStore.findUserByName(uname);
  const score = user && typeof user.score === 'number' ? user.score : 0;
  player.accountScore = score;
  return score;
}

function mapPlayersForClient(room) {
  return room.players.map((pl) => {
    const u = (!pl.isBot && pl.name && userStore && userStore.findUserByName)
      ? (userStore.findUserByName(pl.name).user || null)
      : null;
    const avatar = (!pl.isBot && userStore && userStore.normalizeAvatar)
      ? userStore.normalizeAvatar(u && u.avatar, pl.name)
      : 'spade_a';
    return {
      name: pl.name,
      position: pl.position,
      isBot: !!pl.isBot,
      vip: !!(u && u.vip),
      avatar,
      accountScore: pl.isBot ? null : (u ? (Number(u.score) || 0) : getPlayerAccountScore(pl))
    };
  });
}

function getEffectiveDealWeight(player) {
  if (!player || player.isBot) return BOT_DEAL_WEIGHT;
  if (process.env.FAIR_DEAL_PUBLIC === '1') return 1;
  return normalizeDealWeight(player.dealWeight);
}

function ensureAllUsersDealWeight() {
  try {
    const users = userStore.readUsers();
    let changed = false;
    for (const user of users) {
      if (!Number.isFinite(Number(user.dealWeight)) || Number(user.dealWeight) < 1) {
        user.dealWeight = 1;
        changed = true;
      } else {
        const n = normalizeDealWeight(user.dealWeight);
        if (n !== user.dealWeight) {
          user.dealWeight = n;
          changed = true;
        }
      }
    }
    if (changed) userStore.writeUsers(users);
  } catch (e) {
    console.error('初始化用户发牌权重失败', { error: e.message });
  }
}

// ===================== 房间管理 =====================
const INITIAL_PUBLIC_ROOMS = 10;
const MAX_PUBLIC_ROOMS = Math.max(INITIAL_PUBLIC_ROOMS, Math.min(500, Number(process.env.HUOLONG_MAX_PUBLIC_ROOMS) || 500));
const LOBBY_BROADCAST_INTERVAL_MS = Math.max(100, Number(process.env.LOBBY_BROADCAST_INTERVAL_MS) || 400);

function createRoomRecord(id, extra = {}) {
  return {
    id,
    players: [],
    status: 'waiting',
    gameState: null,
    isPrivate: !!extra.isPrivate,
    isDynamicPublic: !!extra.isDynamicPublic,
    password: extra.password ? String(extra.password) : '',
    creator: extra.creator || null,
    createdAt: Date.now(),
    persistent: {
      isFirstGame: true,
      trumpSuit: null,
      bankerIndex: -1,
      teamLevels: { 0: '3', 1: '3' },  // team0=players 0&2, team1=players 1&3
      scores: { 0: 0, 1: 0 }
    }
  };
}

const rooms = {};
for (let i = 1; i <= INITIAL_PUBLIC_ROOMS; i++) {
  rooms[i] = createRoomRecord(i);
}

function allocateDynamicPublicRoom() {
  for (let id = INITIAL_PUBLIC_ROOMS + 1; id <= MAX_PUBLIC_ROOMS; id++) {
    if (!rooms[id]) {
      rooms[id] = createRoomRecord(id, { isDynamicPublic: true });
      return rooms[id];
    }
  }
  return null;
}

const MAX_PRIVATE_ROOMS = Math.max(50, Math.min(2000, Number(process.env.HUOLONG_MAX_PRIVATE_ROOMS) || 500));

function allocatePrivateRoomId() {
  const privateCount = Object.values(rooms).filter(r => r && r.isPrivate).length;
  if (privateCount >= MAX_PRIVATE_ROOMS) return null;
  for (let attempt = 0; attempt < 50; attempt++) {
    const id = 100000 + Math.floor(Math.random() * 900000);
    if (!rooms[id]) return id;
  }
  return null;
}

function cleanupPrivateRoomIfEmpty(roomId) {
  const r = rooms[roomId];
  if (r && (r.isPrivate || r.isDynamicPublic) && r.players.length === 0) {
    delete rooms[roomId];
  }
}

// 挂载攉龙 HTTP 路由与静态资源（详见 ./routes.js）
registerHuolongRoutes(app, {
  GAME,
  auth,
  userStore,
  security,
  createStaticOptions,
  normalizeCardStyle,
  normalizeTheme,
  rooms,
  createRoomRecord,
  allocatePrivateRoomId,
  allocateDynamicPublicRoom
});

// 定期清理长时间空置的私人房与动态公开房（防止仅创建未进入导致的残留）
setInterval(() => {
  const cutoff = Date.now() - 5 * 60 * 1000;
  for (const [id, r] of Object.entries(rooms)) {
    if (r && (r.isPrivate || r.isDynamicPublic) && r.players.length === 0 && (r.createdAt || 0) < cutoff) {
      delete rooms[id];
    }
  }
}, 60 * 1000).unref?.();

// 玩家注册表：playerId -> 玩家当前状态
const playerRegistry = new Map();

function sendTo(ws, msg) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function requireBotAccess(ws) {
  const sess = auth.requireWsSession(ws);
  if (!sess) {
    sendTo(ws, { type: 'error', message: '未登录，请重新登录' });
    return false;
  }
  if (!userStore.userIsVip(sess.username)) {
    sendTo(ws, { type: 'error', message: '机器人功能仅对 VIP 账号开放' });
    return false;
  }
  return true;
}

// 服务器侧机器人使用“假 ws”，用于兼容现有逻辑里基于 ws 身份查找玩家。
// 机器人不进入 wss.clients，因此不会触发网络心跳/断线逻辑。
let botSeq = 1;
function createBotWs() {
  return {
    readyState: WebSocket.OPEN,
    send: () => {},
    close: () => {},
    ping: () => {},
    terminate: () => {},
    roomId: null,
    playerId: null,
    playerName: null,
    currentPage: 'room'
  };
}

const MAX_HUOLONG_SPECTATORS = 20;
const SPECTATOR_PUBLIC_TYPES = new Set([
  'cardsPlayed',
  'nextTurn',
  'turnTimer',
  'roundEnd',
  'newRound',
  'gameEnd',
  'jokerDeclared',
  'declareFinal',
  'autoTrumpSet',
  'waitingBurying',
  'buryingDone',
  'quickChat',
  'gameAborted',
  'spectatorCount',
  'playerDisconnected',
  'playerReconnected'
]);

function broadcastToSpectators(roomId, msg, excludeWs = null) {
  const room = rooms[roomId];
  if (!room || !Array.isArray(room.spectators) || room.spectators.length === 0) return;
  if (!msg || !SPECTATOR_PUBLIC_TYPES.has(msg.type)) return;
  const text = JSON.stringify(msg);
  room.spectators.forEach(s => {
    if (s && s.ws && s.ws !== excludeWs && s.ws.readyState === WebSocket.OPEN) {
      try { s.ws.send(text); } catch (_) {}
    }
  });
}

function broadcastToRoom(roomId, msg, excludeWs = null) {
  const room = rooms[roomId];
  if (!room) return;
  room.players.forEach(p => {
    if (p.ws !== excludeWs) sendTo(p.ws, msg);
  });
  broadcastToSpectators(roomId, msg, excludeWs);
}

function getRoomInfo(roomId) {
  const r = rooms[roomId];
  return {
    id: r.id,
    status: r.status,
    playerCount: r.players.length,
    isPrivate: !!r.isPrivate,
    allowSpectate: !r.isPrivate && r.allowSpectate !== false,
    spectatorCount: Array.isArray(r.spectators) ? r.spectators.length : 0,
    players: r.players.map((p, i) => ({
      name: p.name,
      position: p.position,
      playerId: p.playerId,
      isBot: !!p.isBot,
      ready: !!p.ready,
      team: getTeamOfPlayer(r, i),
      level: r.persistent.teamLevels[getTeamOfPlayer(r, i)]
    })),
    persistent: {
      isFirstGame: r.persistent.isFirstGame,
      trumpSuit: r.persistent.trumpSuit,
      trumpSuitName: SUIT_NAMES[r.persistent.trumpSuit] || null,
      teamLevels: r.persistent.teamLevels,
      scores: r.persistent.scores,
      bankerIndex: r.persistent.bankerIndex
    }
  };
}

function getAllRooms() {
  return Object.values(rooms)
    .filter(r => r && !r.isPrivate)
    .sort((a, b) => a.id - b.id)
    .map(r => getRoomInfo(r.id));
}

// 大厅广播节流（合并短时间内的高频房间变动，单次序列化，避免千人在线广播风暴）
let _lobbyBroadcastTimer = null;
let _lastLobbyBroadcastAt = 0;
function flushRoomListBroadcast() {
  _lobbyBroadcastTimer = null;
  _lastLobbyBroadcastAt = Date.now();
  const payload = JSON.stringify({ type: 'roomListUpdate', rooms: getAllRooms() });
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN && client.currentPage === 'home') {
      try { client.send(payload); } catch (_) {}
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

// ===================== WebSocket 连接处理 =====================
wss.on('connection', (ws, req) => {
  ws._req = req;
  ws._clientIp = getWsClientIp(req);
  ws.currentPage = 'home';
  ws.isAlive = true;

  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    if (!checkWsRateLimit(ws)) {
      antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'ws_rate_limit', detail: '攉龙 WS 高频发包' });
      return sendTo(ws, { type: 'error', message: '操作过于频繁，请稍后再试' });
    }
    try {
      handleMessage(ws, JSON.parse(raw));
    } catch (e) {
      console.error('WebSocket 消息处理错误', {
        playerName: ws.playerName,
        roomId: ws.roomId,
        error: e.message
      });
    }
  });

  ws.on('close', () => handleDisconnect(ws));
  ws.on('error', (err) => {
    console.error('WebSocket 连接错误', {
      playerName: ws.playerName,
      roomId: ws.roomId,
      error: err.message
    });
  });

  sendTo(ws, { type: 'connected', rooms: getAllRooms() });
});

// 心跳检测
const heartbeat = setInterval(() => {
  wss.clients.forEach(ws => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

wss.on('close', () => clearInterval(heartbeat));

// ===================== 消息处理 =====================
function handleMessage(ws, msg) {
  if (ws.isSpectator && msg && !['identify', 'setPage', 'getRooms', 'clientPing', 'leaveSpectate', 'quickChat', 'spectateRoom'].includes(msg.type)) {
    return sendTo(ws, { type: 'error', message: '观战模式下不可执行对局操作' });
  }
  switch (msg.type) {
    case 'identify':     return handleIdentify(ws, msg);
    case 'setPage':      ws.currentPage = msg.page; break;
    case 'getRooms':     return sendTo(ws, { type: 'roomListUpdate', rooms: getAllRooms() });
    case 'clientPing':
      if (typeof auth.touchWsSession === 'function') auth.touchWsSession(ws);
      return sendTo(ws, { type: 'clientPong' });
    case 'joinRoom':     return handleJoinRoom(ws, msg);
    case 'spectateRoom': return handleSpectateRoom(ws, msg);
    case 'leaveSpectate': return handleLeaveSpectate(ws);
    case 'leaveRoom':    return handleLeaveRoom(ws);
    case 'ready':        return handleReady(ws);
    case 'cancelReady':  return handleCancelReady(ws);
    case 'addBot':       return handleAddBot(ws, msg);
    case 'addBotToSeat': return handleAddBotToSeat(ws, msg);
    case 'removeBot':    return handleRemoveBot(ws, msg);
    case 'declareJoker': return handleDeclareJoker(ws, msg);
    case 'skipDeclare':  return handleSkipDeclare(ws);
    case 'buryCards':    return handleBuryCards(ws, msg);
    case 'jokerClaimChoice': return handleJokerClaimChoice(ws, msg);
    case 'playCards':    return handlePlayCards(ws, msg);
    case 'autoPlay':     return handleAutoPlay(ws);
    case 'requestHint':  return handleRequestHint(ws);
    case 'requestExitVote': return handleRequestExitVote(ws, msg);
    case 'respondExitVote': return handleRespondExitVote(ws, msg);
    case 'forceEscape':  return handleForceEscape(ws);
    case 'quickChat':    return handleQuickChat(ws, msg);
    case 'chat':         return handleChat(ws, msg);
  }
}

function buildReconnectGameState(room, playerIndex) {
  const gs = room.gameState;
  if (!gs) return null;
  const player = room.players[playerIndex];
  return {
    phase: gs.phase,
    bankerIndex: gs.bankerIndex,
    currentTurn: gs.currentTurn,
    trumpSuit: gs.trumpSuit,
    trumpSuitName: SUIT_NAMES[gs.trumpSuit],
    currentLevel: gs.currentLevel,
    idleScore: gs.idleScore,
    players: mapPlayersForClient(room),
    hand: player.hand,
    hasBigJoker: player.hand.some(c => c.jokerType === 'big'),
    handCounts: room.players.map(p => p.hand.length),
    roundPlays: gs.roundPlays.map(rp => ({
      playerIndex: rp.playerIndex,
      playerName: rp.playerName,
      position: rp.position,
      cards: rp.cards
    })),
    playerRoundScores: gs.playerRoundScores || [0, 0, 0, 0],
    playerScoreCards: gs.playerScoreCards || [[], [], [], []],
    teamLevels: room.persistent.teamLevels,
    scores: room.persistent.scores,
    isFirstGame: room.persistent.isFirstGame,
    activeVote: gs.activeVote ? {
      mode: gs.activeVote.mode,
      initiatorName: gs.activeVote.initiatorName,
      initiatorPosition: gs.activeVote.initiatorPosition,
      requiredVoters: gs.activeVote.requiredVoters,
      agreedCount: gs.activeVote.agreed.size,
      agreedList: Array.from(gs.activeVote.agreed),
      totalRequired: gs.activeVote.requiredVoters.length,
      expiresAt: gs.activeVote.expiresAt
    } : null,
    // 出牌 / 扣王阶段：便于重连后「底牌」按钮与扣王弹窗
    ...((gs.phase === 'playing' || gs.phase === 'jokerClaim') ? (() => {
      const choices = gs.jokerClaimChoices || [];
      const myChoice = choices[playerIndex];
      return {
        ...bottomCardsClientPayload(gs, playerIndex),
        bigJokerCount: (player.hand || []).filter(c => c && c.jokerType === 'big').length,
        jokerClaimPending: choices.filter(c => c === null || c === undefined).length,
        jokerClaimDecided: choices.map((c, idx) => (
          c !== null && c !== undefined
            ? { playerIndex: idx, playerName: room.players[idx]?.name }
            : null
        )).filter(Boolean),
        myJokerClaimChoice: myChoice !== null && myChoice !== undefined ? myChoice : null
      };
    })() : {})
  };
}

function handleIdentify(ws, msg) {
  const sess = auth.requireWsSession(ws);
  if (!sess) {
    return sendTo(ws, { type: 'error', message: '未登录，请重新登录' });
  }

  const { playerId, roomId } = msg;
  const authName = sess.username;
  // 始终以登录 session 用户名为准，避免客户端 hl_name 过期导致「身份不一致」
  ws.playerId = playerId;
  ws.playerName = authName;

  let effectivePlayerId = playerId;
  let existing = playerId ? playerRegistry.get(playerId) : null;

  // 如果根据 playerId 没找到，但提供了用户名，则尝试按「用户名」进行断线重连
  if (!existing && authName) {
    for (const [pid, info] of playerRegistry.entries()) {
      if (info && info.name === authName && info.roomId !== null && info.roomId !== undefined) {
        existing = info;
        effectivePlayerId = pid;
        ws.playerId = pid; // 新连接沿用旧的 playerId，便于跨设备重连
        break;
      }
    }
  }

  if (ws.playerId) {
    const timer = disconnectTimers.get(ws.playerId);
    if (timer) { clearTimeout(timer); disconnectTimers.delete(ws.playerId); }
  }

  // 尝试在指定房间中找到该玩家（优先使用已存在记录中的房间）
  const searchRoomId = roomId || (existing && existing.roomId);

  if (searchRoomId && rooms[searchRoomId]) {
    const room = rooms[searchRoomId];
    // 这里必须使用最终确定的 playerId（ws.playerId），否则跨设备/标签重连会找不到玩家
    const player = room.players.find(p =>
      p.playerId === ws.playerId || (p.name === authName && !p.isBot)
    );
    if (player) {
      // 处理“仅剩机器人”的快速关闭等待场景：
      // 如果该断线人类此时从大厅页发起重连（identify 不带 roomId），按需求直接清空房间。
      // 反之，如果从 room/game 页发起重连（identify 带 roomId），则允许正常重连。
      const pending = room._botOnlyReconnectPending;
      const isLobbyReconnectAttempt = typeof roomId === 'undefined' || roomId === null;
      if (pending && !pending.cleared && pending.playerId === player.playerId && isLobbyReconnectAttempt) {
        try {
          // 停止游戏相关计时器
          if (room.gameState?.dealTimer) clearInterval(room.gameState.dealTimer);
          if (room.gameState?.declareTimer) clearTimeout(room.gameState.declareTimer);
          clearPlayTurnTimer(room.gameState);
        } catch (_) {}

        try {
          broadcastToRoom(searchRoomId, {
            type: 'forceReturnLobby',
            message: `${player.name} 从大厅重连，房间已关闭`
          });
        } catch (_) {}

        try {
          room.players.forEach(p => {
            if (p.playerId) playerRegistry.set(p.playerId, { name: p.name, roomId: null, position: null });
            if (p.ws) {
              p.ws.roomId = null;
              p.ws.position = null;
              p.ws.currentPage = 'home';
            }
          });
        } catch (_) {}

        clearAllGameTimers(room.gameState, room.players);
        room.players = [];
        room.status = 'waiting';
        room.gameState = null;
        room.persistent = {
          isFirstGame: true, trumpSuit: null, bankerIndex: -1,
          teamLevels: { 0: '3', 1: '3' }, scores: { 0: 0, 1: 0 }
        };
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
      bindPlayerAccount(player, ws);
      ws.currentPage = room.status === 'playing' ? 'game' : 'room';
      const playerIndex = room.players.indexOf(player);

      sendTo(ws, {
        type: 'reconnected',
        roomInfo: getRoomInfo(searchRoomId),
        position: player.position,
        playerIndex,
        gameState: room.gameState ? buildReconnectGameState(room, playerIndex) : null
      });

      broadcastToRoom(searchRoomId, {
        type: 'playerReconnected',
        playerName: player.name,
        position: player.position
      }, ws);

      playerRegistry.set(ws.playerId, { name: player.name, roomId: searchRoomId, position: player.position });
      // 正常重连成功：清掉 pending 标记，避免后续定时器重复触发清空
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

function handleJoinRoom(ws, msg) {
  const sess = auth.requireWsSession(ws);
  if (!sess) {
    return sendTo(ws, { type: 'error', message: '未登录，请重新登录' });
  }

  const { roomId, desiredPosition } = msg;
  const playerId = msg.playerId || ws.playerId;
  const name = sess.username;
  const room = rooms[roomId];

  if (!room) return sendTo(ws, { type: 'error', message: '房间不存在' });

  const alreadyByWs = room.players.find(p => p.ws === ws);
  if (alreadyByWs) {
    ws.playerId = playerId || ws.playerId;
    if (room.status === 'playing' && room.gameState) {
      ws.currentPage = 'game';
      const playerIndex = room.players.indexOf(alreadyByWs);
      return sendTo(ws, {
        type: 'reconnected',
        roomInfo: getRoomInfo(roomId),
        position: alreadyByWs.position,
        playerIndex,
        gameState: buildReconnectGameState(room, playerIndex)
      });
    }
    return sendTo(ws, { type: 'joinedRoom', roomId, position: alreadyByWs.position, playerName: alreadyByWs.name, roomInfo: getRoomInfo(roomId) });
  }

  const existingPlayer = room.players.find(p =>
    (playerId && p.playerId === playerId) || (p.name === name && !p.isBot)
  );
  if (existingPlayer) {
    if (playerId) {
      const timer = disconnectTimers.get(playerId);
      if (timer) { clearTimeout(timer); disconnectTimers.delete(playerId); }
    }
    existingPlayer.ws = ws;
    clearDisconnectPending(existingPlayer);
    ws.roomId = roomId;
    ws.playerId = existingPlayer.playerId || playerId;
    if (!existingPlayer.playerId && playerId) existingPlayer.playerId = playerId;
    ws.position = existingPlayer.position;
    ws.playerName = existingPlayer.name;
    bindPlayerAccount(existingPlayer, ws);
    playerRegistry.set(ws.playerId, { name: existingPlayer.name, roomId, position: existingPlayer.position });

    if (room.status === 'playing' && room.gameState) {
      ws.currentPage = 'game';
      const playerIndex = room.players.indexOf(existingPlayer);
      return sendTo(ws, {
        type: 'reconnected',
        roomInfo: getRoomInfo(roomId),
        position: existingPlayer.position,
        playerIndex,
        gameState: buildReconnectGameState(room, playerIndex)
      });
    }
    ws.currentPage = 'room';
    return sendTo(ws, { type: 'joinedRoom', roomId, position: existingPlayer.position, playerName: existingPlayer.name, roomInfo: getRoomInfo(roomId) });
  }

  // 新玩家加入，游戏中不允许
  if (room.status === 'playing') return sendTo(ws, { type: 'error', message: '游戏进行中，无法加入' });

  if (room.players.length >= 4) return sendTo(ws, { type: 'error', message: '房间已满（4/4）' });

  // 昵称固定为登录用户名（防止 WS 冒充他人）
  const finalName = sess.username;
  for (const r of Object.values(rooms)) {
    const dup = r.players.find(p => p.name === finalName && p.playerId !== playerId);
    if (dup) {
      return sendTo(ws, { type: 'nameDuplicate', message: `昵称"${finalName}"已被其他玩家使用，请更换昵称` });
    }
  }

  const positions = ['bottom', 'right', 'top', 'left'];
  const usedPos = room.players.map(p => p.position);

  let position;
  // 如果前端指定了座位，并且该座位空闲，则优先使用
  if (desiredPosition && positions.includes(desiredPosition) && !usedPos.includes(desiredPosition)) {
    position = desiredPosition;
  } else {
    position = positions.find(p => !usedPos.includes(p));
  }

  const player = {
    ws, name: finalName,
    position, hand: [], playerId: playerId || null,
    accountUsername: null,
    dealWeight: 1
  };
  bindPlayerAccount(player, ws);

  room.players.push(player);
  ws.roomId = roomId;
  ws.playerId = playerId;
  ws.position = position;
  ws.playerName = player.name;
  ws.currentPage = 'room';

  if (playerId) playerRegistry.set(playerId, { name: player.name, roomId, position });

  sendTo(ws, { type: 'joinedRoom', roomId, position, playerName: player.name, roomInfo: getRoomInfo(roomId) });
  broadcastToRoom(roomId, { type: 'playerJoined', playerName: player.name, position, roomInfo: getRoomInfo(roomId) }, ws);
  broadcastRoomList();
}

function handleAddBot(ws, msg) {
  if (!requireBotAccess(ws)) return;
  const roomId = ws.roomId;
  const room = rooms[roomId];
  if (!room) return sendTo(ws, { type: 'error', message: '未进入房间' });

  if (room.status === 'playing') {
    return sendTo(ws, { type: 'error', message: '游戏进行中，无法添加机器人' });
  }

  if (room.players.length >= 4) {
    return sendTo(ws, { type: 'error', message: '房间已满（4/4）' });
  }

  const need = 4 - room.players.length;
  const rawCount = msg && Number.isFinite(Number(msg.count)) ? Number(msg.count) : need;
  const count = Math.max(1, Math.min(need, rawCount));

  const positions = ['bottom', 'right', 'top', 'left'];
  const usedPos = new Set(room.players.map(p => p.position));

  function nameExists(n) {
    for (const r of Object.values(rooms)) {
      if (r && r.players && r.players.some(p => p.name === n)) return true;
    }
    return false;
  }

  for (let i = 0; i < count; i++) {
    const position = positions.find(p => !usedPos.has(p));
    if (!position) break;
    usedPos.add(position);

    let botName = '';
    do {
      botName = `机器人${botSeq}`;
      botSeq++;
    } while (nameExists(botName));

    const botWs = createBotWs();
    botWs.roomId = roomId;
    botWs.playerId = `bot_${roomId}_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
    botWs.playerName = botName;

    const player = {
      ws: botWs,
      name: botName,
      position,
      hand: [],
      playerId: botWs.playerId,
      ready: true,
      autoPlay: true,
      isBot: true,
      accountUsername: null,
      dealWeight: BOT_DEAL_WEIGHT
    };

    room.players.push(player);

    // 通知房间中其他玩家更新界面
    broadcastToRoom(roomId, {
      type: 'playerJoined',
      playerName: player.name,
      position: player.position,
      roomInfo: getRoomInfo(roomId)
    });
  }

  broadcastRoomList();

  // 如果用户已准备且机器人补齐后满足全员已准备，则直接开局
  if (room.players.length === 4 && room.players.every(p => p.ready)) {
    setTimeout(() => startGame(room, roomId), 1000);
  }
}

function handleAddBotToSeat(ws, msg) {
  if (!requireBotAccess(ws)) return;
  const roomId = ws.roomId;
  const room = rooms[roomId];
  if (!room) return sendTo(ws, { type: 'error', message: '未进入房间' });

  if (room.status === 'playing') {
    return sendTo(ws, { type: 'error', message: '游戏进行中，无法添加机器人' });
  }

  if (room.players.length >= 4) {
    return sendTo(ws, { type: 'error', message: '房间已满（4/4）' });
  }

  const positions = ['bottom', 'right', 'top', 'left'];
  const position = String(msg && msg.position ? msg.position : '').trim();
  if (!positions.includes(position)) {
    return sendTo(ws, { type: 'error', message: '座位参数不正确' });
  }

  if (room.players.some(p => p.position === position)) {
    return sendTo(ws, { type: 'error', message: '该座位已有玩家' });
  }

  function nameExists(n) {
    for (const r of Object.values(rooms)) {
      if (r && r.players && r.players.some(p => p.name === n)) return true;
    }
    return false;
  }

  let botName = '';
  do {
    botName = `机器人${botSeq}`;
    botSeq++;
  } while (nameExists(botName));

  const botWs = createBotWs();
  botWs.roomId = roomId;
  botWs.playerId = `bot_${roomId}_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
  botWs.playerName = botName;

  const player = {
    ws: botWs,
    name: botName,
    position,
    hand: [],
    playerId: botWs.playerId,
    ready: true,
    autoPlay: true,
    isBot: true,
    accountUsername: null,
    dealWeight: BOT_DEAL_WEIGHT
  };

  room.players.push(player);

  broadcastToRoom(roomId, {
    type: 'playerJoined',
    playerName: player.name,
    position: player.position,
    roomInfo: getRoomInfo(roomId)
  });

  broadcastRoomList();

  // 若补齐后全员已准备，则直接开局
  if (room.players.length === 4 && room.players.every(p => p.ready)) {
    setTimeout(() => startGame(room, roomId), 1000);
  }
}

function handleRemoveBot(ws, msg) {
  if (!requireBotAccess(ws)) return;
  const roomId = ws.roomId;
  const room = rooms[roomId];
  if (!room) return sendTo(ws, { type: 'error', message: '未进入房间' });

  if (room.status === 'playing') {
    return sendTo(ws, { type: 'error', message: '游戏进行中，无法移除机器人' });
  }

  const position = String(msg && msg.position ? msg.position : '').trim();
  const idx = room.players.findIndex(p => p.position === position && p.isBot);
  if (idx === -1) return sendTo(ws, { type: 'error', message: '该座位没有机器人' });

  const [bot] = room.players.splice(idx, 1);

  broadcastToRoom(roomId, {
    type: 'playerLeft',
    playerName: bot.name,
    position: bot.position,
    roomInfo: getRoomInfo(roomId)
  });

  broadcastRoomList();
}

// 当房间内已无任何人类玩家时，清空所有机器人并重置桌子（离开房间 / 断线等任意方式离开后统一处理）
function clearAllBotsIfRoomHasNoHumans(room, roomId) {
  if (!room || roomId == null) return;
  const humans = room.players.filter(p => p && !p.isBot);
  if (humans.length > 0) return;
  if (!room.players.length) return;

  try {
    room.players.forEach(p => {
      if (p.playerId) {
        playerRegistry.set(p.playerId, { name: p.name, roomId: null, position: null });
      }
      if (p.ws) {
        p.ws.roomId = null;
        p.ws.position = null;
      }
    });
  } catch (_) {}

  clearAllGameTimers(room.gameState, room.players);
  room.players = [];
  room.status = 'waiting';
  room.gameState = null;
  room.persistent = {
    isFirstGame: true, trumpSuit: null, bankerIndex: -1,
    teamLevels: { 0: '3', 1: '3' }, scores: { 0: 0, 1: 0 }
  };
  try {
    delete room._allDisconnectedCleared;
    delete room._botOnlyReconnectPending;
  } catch (_) {}
}

function handleLeaveRoom(ws) {
  if (!ws.roomId) return;
  const room = rooms[ws.roomId];
  if (!room) return;
  const rid = ws.roomId;

  const prevPlayers = room.players.slice();

  // 兼容多种场景：
  // - 正常离开：通过 ws 匹配
  // - 重连 / 被重置登录：可能存在旧 ws，但 playerId 一致
  const idx = room.players.findIndex(p => {
    if (p.ws === ws) return true;
    if (ws.playerId && p.playerId && p.playerId === ws.playerId) return true;
    return false;
  });
  if (idx !== -1) {
    const [player] = room.players.splice(idx, 1);

    if (room.status === 'playing' && room.players.length < 4) {
      // 认为是该玩家中途逃跑：他-300 分，其余三人各+100 分（同桌其余三人均为机器人时不扣分）
      try {
        if (player && player.name && shouldApplyDisconnectScore(prevPlayers, player)) {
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
        console.error('处理逃跑积分时出错', { roomId: rid, error: e.message });
      }

      clearAllGameTimers(room.gameState, room.players);
      room.status = 'waiting';
      room.gameState = null;
      // 游戏中途有人离开，重置跨局状态
      room.persistent = {
        isFirstGame: true, trumpSuit: null, bankerIndex: -1,
        teamLevels: { 0: '3', 1: '3' }, scores: { 0: 0, 1: 0 }
    };
      broadcastToRoom(rid, { type: 'gameAborted', message: `${player.name} 已离开，游戏中止` });
    }

    broadcastToRoom(rid, {
      type: 'playerLeft',
      playerName: player.name,
      position: player.position,
      roomInfo: getRoomInfo(rid)
    });
  }

  // 所有人类已离开（含本消息刚离开者）：桌上只剩机器人则全部清掉
  clearAllBotsIfRoomHasNoHumans(room, rid);

  // 房间清空后重置跨局状态（若为私人房则自动回收）
  if (room.players.length === 0) {
    room.persistent = {
      isFirstGame: true, trumpSuit: null, bankerIndex: -1,
        teamLevels: { 0: '3', 1: '3' }, scores: { 0: 0, 1: 0 }
    };
    cleanupPrivateRoomIfEmpty(rid);
  }

  if (ws.playerId) playerRegistry.set(ws.playerId, { name: ws.playerName, roomId: null, position: null });
  ws.roomId = null;
  ws.position = null;
  ws.currentPage = 'home';
  broadcastRoomList();
}

// 断线宽限期（页面跳转场景下 WS 先断后重连，不能立即移除玩家）
const disconnectTimers = new Map();
const DISCONNECT_GRACE_MS = 60000; // 60秒断线重连宽限

function buildSpectatorGameState(room) {
  const gs = room && room.gameState;
  if (!gs) return null;
  const bottomArr = Array.isArray(gs.bottomCards) ? gs.bottomCards : [];
  const bottomBigJokers = bottomArr.filter(c => c && c.jokerType === 'big').length;
  // 隐私红线：观战者仅在底牌全桌公开（含大王）或完局时可见底牌；严禁包含任何玩家手牌
  const bottomVisible = bottomBigJokers > 0 || gs.phase === 'end';
  return {
    isSpectator: true,
    phase: gs.phase,
    bankerIndex: gs.bankerIndex,
    currentTurn: gs.currentTurn,
    trumpSuit: gs.trumpSuit,
    trumpSuitName: SUIT_NAMES[gs.trumpSuit] || '',
    currentLevel: gs.currentLevel,
    idleScore: gs.idleScore || 0,
    players: mapPlayersForClient(room),
    hand: [],
    hasBigJoker: false,
    handCounts: room.players.map(p => (p && Array.isArray(p.hand) ? p.hand.length : 0)),
    roundPlays: (gs.roundPlays || []).map(rp => ({
      playerIndex: rp.playerIndex,
      playerName: rp.playerName,
      position: rp.position,
      cards: rp.cards
    })),
    playerRoundScores: gs.playerRoundScores || [0, 0, 0, 0],
    playerScoreCards: gs.playerScoreCards || [[], [], [], []],
    teamLevels: room.persistent.teamLevels,
    scores: room.persistent.scores,
    isFirstGame: room.persistent.isFirstGame,
    bottomBigJokers,
    bottomVisible,
    bottomCards: bottomVisible ? bottomArr : undefined,
    spectatorCount: Array.isArray(room.spectators) ? room.spectators.length : 0
  };
}

function handleSpectateRoom(ws, msg) {
  const sess = auth.requireWsSession(ws);
  if (!sess) return sendTo(ws, { type: 'error', message: '未登录，请重新登录' });
  const roomId = parseInt(msg && msg.roomId, 10);
  const room = rooms[roomId];
  if (!room) return sendTo(ws, { type: 'error', message: '房间不存在' });
  if (room.isPrivate || room.allowSpectate === false) {
    return sendTo(ws, { type: 'error', message: '该房间已禁止观战' });
  }
  if (room.status !== 'playing' || !room.gameState) {
    return sendTo(ws, { type: 'error', message: '当前房间未在对局中，无法观战' });
  }
  // 防作弊：禁止本房间局内真人玩家同号观战（防止借观战视角获取额外信息）
  if (room.players.some(p => p && !p.isBot && p.name === sess.username)) {
    return sendTo(ws, { type: 'error', message: '对局中的玩家不可观战本房间' });
  }
  if (!Array.isArray(room.spectators)) room.spectators = [];
  const existing = room.spectators.find(s => s && (s.ws === ws || s.name === sess.username));
  if (!existing && room.spectators.length >= MAX_HUOLONG_SPECTATORS) {
    return sendTo(ws, { type: 'error', message: `观战席已满（${MAX_HUOLONG_SPECTATORS}人）` });
  }
  if (existing) {
    existing.ws = ws;
  } else {
    room.spectators.push({ ws, name: sess.username, lastQuickChatAt: 0 });
  }
  ws.isSpectator = true;
  ws.spectateRoomId = roomId;
  ws.roomId = roomId;
  ws.playerName = sess.username;
  ws.currentPage = 'game';
  sendTo(ws, {
    type: 'spectating',
    roomId,
    roomInfo: getRoomInfo(roomId),
    gameState: buildSpectatorGameState(room)
  });
  broadcastToRoom(roomId, { type: 'spectatorCount', count: room.spectators.length });
  broadcastRoomList();
}

function handleLeaveSpectate(ws) {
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

function handleDisconnect(ws) {
  if (ws && ws.isSpectator) {
    handleLeaveSpectate(ws);
    return;
  }
  const playerId = ws.playerId;
  const roomId = ws.roomId;
  if (!playerId || !roomId) {
    handleLeaveRoom(ws);
    return;
  }

  // 当房间“只剩机器人”场景出现断线时，我们希望更快清房间，
  // 但不能立刻清空，否则会误伤正常页面跳转（跳转会先 close WS 再重连）。
  // 这里用 fastClose 表示：断线后采用更短宽限期；如果玩家在宽限期内重连，断线定时器会被取消。
  let fastClose = false;

  // 立即向同桌玩家提示该玩家已断线（等待60秒重连）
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

      // 目标效果：当房间中“没有任何已连接的人类玩家”时，采用更短宽限期（5s）。
      // 避免误伤：如果人类在 5s 内正常重连，handleIdentify 会取消定时器。
      if (!player.isBot && connectedHumanCount === 0) {
        fastClose = true;
      }

      // 仅剩机器人场景：为“大厅重连绕过”做额外强制清空标记
      if (hasBots && !player.isBot && humanCount === 1) {
        room._botOnlyReconnectPending = {
          playerId,
          cleared: false,
          createdAt: Date.now()
        };
      }

      // 对局中断线自动托管（15 秒后若仍未重连且轮到该玩家出牌，由系统暂代出牌，重连即恢复）
      if (process.env.HUOLONG_AUTO_TRUSTEE !== '0' && !fastClose && room.status === 'playing' && room.gameState && !player.isBot) {
        const trusteeInterval = setInterval(() => {
          const r = rooms[roomId];
          if (!r || r.status !== 'playing' || !r.gameState) {
            clearInterval(trusteeInterval);
            return;
          }
          const idx = r.players.findIndex(p => p && p.playerId === playerId);
          if (idx === -1 || !r.players[idx]._disconnectPending) {
            clearInterval(trusteeInterval);
            return;
          }
          if (r.gameState.phase === 'playing' && r.gameState.currentTurn === idx) {
            try { executeAutoPlay(r, roomId, idx); } catch (_) {}
          }
        }, 15000);
        trusteeInterval.unref?.();
        player._trusteeInterval = trusteeInterval;
      }
    }
  }

  const graceMs = fastClose ? 5000 : DISCONNECT_GRACE_MS;
  const timer = setTimeout(() => {
    disconnectTimers.delete(playerId);
    const room = rooms[roomId];
    if (!room) return;

    const player = room.players.find(p => p.playerId === playerId);
    if (!player) return;

    // 目标：当房间内“没有任何已连接的人类玩家”时，清空桌子
    // （在这个定时器触发时，说明断线玩家没有在宽限期内重连）
    const connectedHumanCount = countConnectedHumans(room);
    const shouldCloseNow = fastClose && connectedHumanCount === 0 && !player.isBot;
    if (shouldCloseNow) {
      try {
        // 避免重复清空：多个人断线会触发多个定时器
        if (room._allDisconnectedCleared) return;
        room._allDisconnectedCleared = true;

        if (room.status === 'playing') {
          const humanPlayers = room.players.filter(p => p && !p.isBot && p.name);
          const n = humanPlayers.length;
          const applyScore = n > 1 || (n === 1 && shouldApplyDisconnectScore(room.players, humanPlayers[0]));
          if (applyScore) {
            const delta = -300 + 100 * (n - 1);
            humanPlayers.forEach(p => userStore.adjustUserScore(p.name, delta));
          }
          clearAllGameTimers(room.gameState, room.players);
        }

        broadcastToRoom(roomId, {
          type: 'forceReturnLobby',
          message: '桌子内所有玩家已断开连接，房间已关闭'
        });

        room.players.forEach(p => {
          if (p.playerId) {
            playerRegistry.set(p.playerId, { name: p.name, roomId: null, position: null });
          }
          if (p.ws) {
            p.ws.roomId = null;
            p.ws.position = null;
            p.ws.currentPage = 'home';
          }
        });

        room.players = [];
        room.status = 'waiting';
        room.gameState = null;
        room.persistent = {
          isFirstGame: true, trumpSuit: null, bankerIndex: -1,
          teamLevels: { 0: '3', 1: '3' }, scores: { 0: 0, 1: 0 }
        };
        broadcastRoomList();
        console.warn('房间因全员断线关闭', { roomId });
      } catch (e) {
        console.error('全员断线关闭房间失败', { roomId, error: e.message });
      }
      return;
    }

    // 断线宽限内已重连则跳过；仍标记 pending 时继续超时处理
    if (!player._disconnectPending && player.ws && player.ws.readyState === WebSocket.OPEN) return;

    if (room.status === 'playing') {
      // 游戏进行中：该玩家 60 秒内未重连，整局作废（同桌其余三人均为机器人时不扣分）
      try {
        if (shouldApplyDisconnectScore(room.players, player)) {
          room.players.forEach(p => {
            if (!p || !p.name || p.isBot) return;
            if (p.playerId === playerId || p.name === player.name) {
              userStore.adjustUserScore(p.name, -300);
            } else {
              userStore.adjustUserScore(p.name, 100);
            }
          });
        }
      } catch (e) {
        console.error('断线超时积分处理出错', { roomId, error: e.message });
      }
      if (room.gameState?.dealTimer) clearInterval(room.gameState.dealTimer);
      if (room.gameState?.declareTimer) clearTimeout(room.gameState.declareTimer);

      broadcastToRoom(roomId, {
        type: 'forceReturnLobby',
        message: `${player.name} 掉线超时未重连，所有玩家返回大厅`
      });
      console.warn('掉线超时，游戏作废', { roomId, playerName: player.name });

      clearAllGameTimers(room.gameState, room.players);
      // 清除所有玩家的房间状态
      room.players.forEach(p => {
        if (p.playerId) {
          playerRegistry.set(p.playerId, { name: p.name, roomId: null, position: null });
        }
        if (p.ws) {
          p.ws.roomId = null;
          p.ws.position = null;
          p.ws.currentPage = 'home';
        }
      });

      room.players = [];
      room.status = 'waiting';
      room.gameState = null;
      room.persistent = {
        isFirstGame: true, trumpSuit: null, bankerIndex: -1,
        teamLevels: { 0: '3', 1: '3' }, scores: { 0: 0, 1: 0 }
      };
      broadcastRoomList();
    } else {
      // 未在游戏中：仅移除该玩家的座位
      try {
        handleLeaveRoom(ws);
      } catch (e) {
        console.error('断线超时移除玩家失败', { roomId, error: e.message });
      }
    }
  }, graceMs);

  disconnectTimers.set(playerId, timer);
}

// ===================== 准备与开始 =====================
function handleReady(ws) {
  const room = rooms[ws.roomId];
  if (!room) return;
  if (room.status === 'playing') return sendTo(ws, { type: 'error', message: '游戏已经开始' });

  const player = room.players.find(p => p.ws === ws || p.playerId === ws.playerId);
  if (!player) return;

  player.ready = true;

  broadcastToRoom(ws.roomId, {
    type: 'readyUpdate',
    playerName: player.name,
    position: player.position,
    ready: true,
    roomInfo: getRoomInfo(ws.roomId)
  });

  // 检查是否全部准备
  if (room.players.length === 4 && room.players.every(p => p.ready)) {
    setTimeout(() => startGame(room, ws.roomId), 1000);
  }
}

function handleCancelReady(ws) {
  const room = rooms[ws.roomId];
  if (!room || room.status === 'playing') return;

  const player = room.players.find(p => p.ws === ws || p.playerId === ws.playerId);
  if (!player) return;

  player.ready = false;

  broadcastToRoom(ws.roomId, {
    type: 'readyUpdate',
    playerName: player.name,
    position: player.position,
    ready: false,
    roomInfo: getRoomInfo(ws.roomId)
  });
}

function startGame(room, roomId) {
  if (room.status === 'playing') return;
  if (room.players.length < 4) return;
  if (!room.players.every(p => p.ready)) return;

  room.status = 'playing';
  const deck = shuffle(createDeck());
  const per = room.persistent;
  const humanCount = room.players.filter(p => p && p.name && !p.isBot).length;
  const isFormalMatch = humanCount === 4;

  room.players.forEach(p => {
    p.hand = [];
    if (p.isBot) {
      p.accountUsername = null;
      p.dealWeight = BOT_DEAL_WEIGHT;
    } else {
      bindPlayerAccount(p, p.ws);
    }
    // 4 真人正式积分局强制全员发牌权重为 1；仅含 AI 补位的练习局允许自定义权重
    if (isFormalMatch) p.dealWeight = 1;
    // 机器人：保持“已准备 + 托管”，便于用户只需少量操作即可直接对局。
    if (p.isBot) {
      p.ready = true;
      p.autoPlay = true;
    } else {
      p.ready = false;
      p.autoPlay = false;
    }
  });

  // 每次开局（含 2/3 真人 + AI 补位练习局）都扫描本局真人同 IP 同桌告警（留痕不强踢，避免误杀同住家庭玩家）
  {
    const ipToUsers = new Map();
    room.players.forEach(p => {
      if (!p || p.isBot || !p.name || !p.ws) return;
      const rawIp = p.ws._clientIp ? String(p.ws._clientIp).trim() : '';
      const ip = rawIp.startsWith('::ffff:') ? rawIp.slice(7) : rawIp;
      if (!ip || ip === 'unknown' || ip === '127.0.0.1' || ip === '::1') return;
      if (!ipToUsers.has(ip)) ipToUsers.set(ip, []);
      ipToUsers.get(ip).push(p.name);
    });
    ipToUsers.forEach((dupUsers) => {
      if (dupUsers.length >= 2) {
        antiCheat?.recordViolation({
          username: dupUsers.join(','),
          game: GAME,
          type: 'huolong_same_ip_table',
          detail: `房间 ${roomId} 存在同 IP 多人同桌`
        });
      }
    });
  }

  // 确定本局级牌：庄家所在队伍的级别
  let currentLevel;
  if (per.isFirstGame || per.bankerIndex < 0) {
    currentLevel = per.teamLevels[0];  // 首局默认取 team0 的级别（亮主定庄后会调整）
  } else {
    const bankerTeam = getTeamOfPlayer(room, per.bankerIndex);
    currentLevel = per.teamLevels[bankerTeam];
  }

  room.gameState = {
    bottomCards: deck.slice(156, 162),
    bankerIndex: per.isFirstGame ? -1 : per.bankerIndex,
    currentTurn: -1,
    phase: 'dealing',
    trumpSuit: per.isFirstGame ? null : per.trumpSuit,
    currentLevel: currentLevel,
    roundPlays: [],
    playedHistory: [],
    idleScore: 0,
    playerRoundScores: [0, 0, 0, 0],
    playerScoreCards: [[], [], [], []],
    declareCount: 0,
    dealDeck: deck.slice(0, 156),
    dealRound: 0,
    _pendingJokerCount: 0,
    firstBigJokerOwner: null,
    _declareFinalized: false,
    _bottomCardsDealt: false
  };

  const isFirstGame = per.isFirstGame;

  room.players.forEach((p, i) => {
    sendTo(p.ws, {
      type: 'gameStarted',
      playerIndex: i,
      hand: [],
      position: p.position,
      hasBigJoker: false,
      players: mapPlayersForClient(room),
      phase: 'dealing',
      currentLevel,
      isFirstGame,
      trumpSuit: isFirstGame ? null : per.trumpSuit,
      trumpSuitName: isFirstGame ? null : SUIT_NAMES[per.trumpSuit],
      bankerIndex: isFirstGame ? -1 : per.bankerIndex,
      bankerName: isFirstGame ? null : room.players[per.bankerIndex]?.name,
      teamLevels: per.teamLevels,
      scores: per.scores
    });
  });

  // 每333ms发一轮（每轮每人1张），每秒约3张/人，39轮≈13秒
  room.gameState.dealTimer = setInterval(() => {
    dealNextRound(room, roomId);
  }, 333);

  broadcastRoomList();
}

function showBottomCardsPeekIfPending(room, roomId) {
  const gs = room.gameState;
  if (!gs) return;
  if (!gs._bottomPeekPending || gs._bottomPeekShown) return;

  gs._bottomPeekPending = false;
  gs._bottomPeekShown = true;

  try {
    broadcastToRoom(roomId, {
      type: 'showBottomCards',
      cards: gs.bottomCards || [],
      durationMs: 10000
    });
    if (gs._bottomPeekHideTimer) clearTimeout(gs._bottomPeekHideTimer);
    gs._bottomPeekHideTimer = setTimeout(() => {
      try { broadcastToRoom(roomId, { type: 'hideBottomCards' }); } catch (_) {}
    }, 10000);
  } catch (_) {}
}

// 机器人没有真实前端：收到 canDeclare 后不会点“亮牌”。在服务端代为调用 handleDeclareJoker，
// 与真人逻辑一致（首局、大王后第一张非王牌定主等）。用 setTimeout(0) 避免在 dealNextRound 循环内重入。
function tryBotAutoDeclareJoker(roomId, playerIdx) {
  const room = rooms[roomId];
  if (!room || !room.gameState) return;
  if (!room.persistent.isFirstGame) return;
  const gs = room.gameState;
  if (gs.phase !== 'dealing' && gs.phase !== 'declaring') return;
  const player = room.players[playerIdx];
  if (!player || !player.isBot) return;
  const bigJokerCount = (player.hand || []).filter(c => c.jokerType === 'big').length;
  if (bigJokerCount < 1) return;

  // 自己已点过亮牌，正在等下一张飞牌定花色：勿重复 declare
  if (gs.pendingDeclarer !== null && gs.pendingDeclarer !== undefined) {
    if (gs.pendingDeclarer === playerIdx) return;
    // 其他玩家在等定花色，不抢
    return;
  }

  const hasDeclarer = gs.declarer && typeof gs.declarer.playerIdx === 'number';
  if (hasDeclarer) {
    // 自己或对家已亮主，绝不反亮（严格按物理座位分队）
    if (gs.declarer.playerIdx === playerIdx || getTeamOfPlayer(room, gs.declarer.playerIdx) === getTeamOfPlayer(room, playerIdx)) return;
  }
  if (!shouldBotDeclareJoker(player, gs)) return;

  handleDeclareJoker(player.ws, {});
}

function clearDeclareTimer(gs) {
  if (gs && gs.declareTimer) {
    clearTimeout(gs.declareTimer);
    gs.declareTimer = null;
  }
}

function scheduleDeclareFinalize(room, roomId, delayMs = 5000) {
  const gs = room.gameState;
  if (!gs) return;
  clearDeclareTimer(gs);
  gs.declareTimer = setTimeout(() => {
    gs.declareTimer = null;
    if (room.gameState && room.gameState.phase === 'declaring') {
      finalizeDeclare(room, roomId);
    }
  }, delayMs);
}

function scheduleAutoFirstJokerDeclare(room, roomId, delayMs = 30000) {
  const gs = room.gameState;
  if (!gs) return;
  clearDeclareTimer(gs);
  gs.declareTimer = setTimeout(() => {
    gs.declareTimer = null;
    if (room.gameState && room.gameState.phase === 'declaring') {
      autoFirstJokerDeclare(room, roomId);
    }
  }, delayMs);
}

function dealNextRound(room, roomId) {
  const gs = room.gameState;
  if (!gs || (gs.phase !== 'dealing' && gs.phase !== 'declaring')) {
    if (gs && gs.dealTimer) clearInterval(gs.dealTimer);
    return;
  }

  const round = gs.dealRound;
  if (round >= 39) {
    clearInterval(gs.dealTimer);
    gs.dealTimer = null;
    gs.dealDeck = null;

    // 发牌完成
    broadcastToRoom(roomId, { type: 'dealingDone' });
    // 关键变化：
    // 首局“亮主”是在发牌结束后进行的，因此底牌不应立刻公开。
    // 下面把底牌公开推迟到首次出现正式亮主（jokerDeclared）或自动亮主（autoTrumpSet）之后再显示。
    gs._bottomPeekPending = true;
    gs._bottomPeekShown = false;
    if (gs._bottomPeekHideTimer) {
      clearTimeout(gs._bottomPeekHideTimer);
      gs._bottomPeekHideTimer = null;
    }

    const per = room.persistent;

    if (!per.isFirstGame && gs.trumpSuit && gs.bankerIndex >= 0) {
      // 非首局：已有庄家和主花色，跳过亮主，直接进入扣底
      gs.phase = 'burying';
      broadcastToRoom(roomId, {
        type: 'declareFinal',
        trumpSuit: gs.trumpSuit,
        trumpSuitName: SUIT_NAMES[gs.trumpSuit],
        bankerIndex: gs.bankerIndex,
        bankerName: room.players[gs.bankerIndex].name,
        isAutoAssigned: true
      });
      // 主花色已确定：现在允许底牌公开（10秒）
      showBottomCardsPeekIfPending(room, roomId);
      setTimeout(() => startBurying(room, roomId), 1500);
    } else {
      // 首局：进入亮主流程
      if (gs.phase === 'dealing') {
        gs.phase = 'declaring';
      }

      // 发牌结束时有 pendingDeclarer 但还未确定花色
      if (gs.pendingDeclarer !== null && gs.pendingDeclarer !== undefined && !gs.declarer) {
        const pIdx = gs.pendingDeclarer;
        const player = room.players[pIdx];
        const declareCount = gs._pendingJokerCount || 1;
        const suit = getSuitForNthJoker(player, declareCount) || SUITS[0];

        gs.declarer = { playerIdx: pIdx, suit, jokerCount: declareCount };
        gs.declarerPlayerIdx = pIdx;
        gs.trumpSuit = suit;
        gs.bankerIndex = pIdx;
        gs.pendingDeclarer = null;

        broadcastToRoom(roomId, {
          type: 'jokerDeclared',
          playerIndex: pIdx,
          playerName: player.name,
          suit,
          suitName: SUIT_NAMES[suit],
          jokerCount: gs.declarer.jokerCount,
          canCounter: gs.declarer.jokerCount < 2
        });
        // 首次正式亮主：现在允许底牌公开（10秒）
        showBottomCardsPeekIfPending(room, roomId);
      }

      // 发牌过程中已亮主时，当时尚未设置 _bottomPeekPending，showBottomCardsPeekIfPending 会直接 return；
      // 发牌结束处已把 _bottomPeekPending 置 true，这里补一次底牌 10 秒展示。
      if (gs.declarer && typeof gs.declarer.playerIdx === 'number') {
        showBottomCardsPeekIfPending(room, roomId);
      }

      if (gs.declarer) {
        scheduleDeclareFinalize(room, roomId);
      } else {
        // 发牌结束后 30 秒内无人亮牌：由第一个摸到大王的玩家自动亮牌；若无人有大王则按底牌自动定主
        // 关键点：这里要把“亮牌资格”重新下发给所有拥有大王的玩家。
        // 否则如果第一个大王持有者没有及时点击，其他持有大王的玩家可能因为错过 canDeclare
        //（例如网络抖动/重连/渲染时序）导致页面没有亮牌按钮。
        try {
          const currentDeclarerIdx = gs.declarerPlayerIdx ?? gs.pendingDeclarer;
          const hasDeclarer = currentDeclarerIdx !== null && currentDeclarerIdx !== undefined;
          const prevCount = gs.declarer ? gs.declarer.jokerCount : (gs._pendingJokerCount || 0);

          room.players.forEach((pl, idx) => {
            const hand = pl && pl.hand ? pl.hand : [];
            const bjCount = hand.filter(c => c && c.jokerType === 'big').length;
            if (bjCount <= 0) return;
            sendTo(pl.ws, {
              type: 'canDeclare',
              bigJokerCount: bjCount,
              hasDeclarer,
              isSelfDeclarer: currentDeclarerIdx === idx,
              declarerJokerCount: prevCount
            });
            if (pl.isBot) {
              setTimeout(() => tryBotAutoDeclareJoker(roomId, idx), 0);
            }
          });
        } catch (_) {}

        scheduleAutoFirstJokerDeclare(room, roomId);
      }
    }
    return;
  }

  // 本轮给每人发1张（按玩家权重加权抽取，不放回）
  for (let i = 0; i < 4; i++) {
    const player = room.players[i];
    const card = drawWeightedCardFromDeck(
      gs.dealDeck,
      getEffectiveDealWeight(player),
      gs.trumpSuit,
      gs.currentLevel
    );
    if (!card || !player) continue;
    player.hand.push(card);

    sendTo(player.ws, {
      type: 'cardDealt',
      card,
      dealRound: round,
      totalCards: player.hand.length,
      isBigJoker: card.jokerType === 'big'
    });

    // 首局：收到大王通知该玩家可以选择亮牌；非首局跳过亮牌流程
    if (room.persistent.isFirstGame) {
      if (card.jokerType === 'big') {
        // 记录第一个摸到大王的玩家，用于超时自动亮牌
        if (gs.firstBigJokerOwner === null || gs.firstBigJokerOwner === undefined) {
          gs.firstBigJokerOwner = i;
        }
        const bjCount = player.hand.filter(c => c.jokerType === 'big').length;
        const currentDeclarerIdx = gs.declarerPlayerIdx ?? gs.pendingDeclarer;
        const isSelf = currentDeclarerIdx === i;
        const prevCount = gs.declarer ? gs.declarer.jokerCount : (gs._pendingJokerCount || 0);

        sendTo(player.ws, {
          type: 'canDeclare',
          bigJokerCount: bjCount,
          hasDeclarer: currentDeclarerIdx !== null && currentDeclarerIdx !== undefined,
          isSelfDeclarer: isSelf,
          declarerJokerCount: prevCount
        });
        if (player.isBot) {
          setTimeout(() => tryBotAutoDeclareJoker(roomId, i), 0);
        }
      }

      // 如果有 pendingDeclarer 且该玩家收到非王牌，自动确定花色
      if (gs.pendingDeclarer === i && !card.isJoker) {
        const declareCount = gs._pendingJokerCount || 1;
        const suit = getSuitForNthJoker(player, declareCount) || card.suit;
        const bigCount = player.hand.filter(c => c.jokerType === 'big').length;
        gs.declarer = { playerIdx: i, suit, jokerCount: declareCount };
        gs.declarerPlayerIdx = i;
        gs.trumpSuit = suit;
        gs.bankerIndex = i;
        gs.pendingDeclarer = null;

        broadcastToRoom(roomId, {
          type: 'jokerDeclared',
          playerIndex: i,
          playerName: player.name,
          suit,
          suitName: SUIT_NAMES[suit],
          jokerCount: declareCount,
          canCounter: declareCount < 2,
          autoCard: card
        });
        showBottomCardsPeekIfPending(room, roomId);

        // 如果还有更多大王，通知可以继续亮
        if (bigCount > declareCount) {
          sendTo(player.ws, {
            type: 'canDeclare',
            bigJokerCount: bigCount,
            hasDeclarer: true,
            isSelfDeclarer: true,
            declarerJokerCount: declareCount
          });
          if (player.isBot) {
            setTimeout(() => tryBotAutoDeclareJoker(roomId, i), 0);
          }
        }

        scheduleDeclareFinalize(room, roomId);
      }
    }
  }

  gs.dealRound++;
}

function autoSetTrump(room, roomId) {
  const gs = room.gameState;
  let trumpCard = gs.bottomCards.find(c => !c.isJoker);
  if (!trumpCard) trumpCard = gs.bottomCards[0];
  gs.trumpSuit = trumpCard.isJoker ? SUITS[0] : trumpCard.suit;
  gs.bankerIndex = 0;

  if (room.persistent.isFirstGame) {
    room.persistent.trumpSuit = gs.trumpSuit;
    room.persistent.bankerIndex = 0;
    room.persistent.isFirstGame = false;
  }

  broadcastToRoom(roomId, {
    type: 'autoTrumpSet',
    trumpSuit: gs.trumpSuit,
    trumpSuitName: SUIT_NAMES[gs.trumpSuit],
    bankerIndex: 0,
    bankerName: room.players[0].name
  });
  showBottomCardsPeekIfPending(room, roomId);

  setTimeout(() => startBurying(room, roomId), 1000);
}

// 发牌结束后超时无人亮牌时，由第一个摸到大王的玩家自动亮牌；若无人有大王则退回到底牌自动定主
function autoFirstJokerDeclare(room, roomId) {
  const gs = room.gameState;
  if (!gs || gs.phase !== 'declaring') return;

  // 已经有人正式亮牌了，直接进入 finalize 流程
  if (gs.declarer && typeof gs.declarer.playerIdx === 'number') {
    finalizeDeclare(room, roomId);
    return;
  }

  const idx = gs.firstBigJokerOwner;
  if (idx === null || idx === undefined || !room.players[idx]) {
    // 理论上不会发生；兜底：仍然按底牌自动定主
    autoSetTrump(room, roomId);
    return;
  }

  const player = room.players[idx];
  const hand = player.hand || [];
  const bigCount = hand.filter(c => c.jokerType === 'big').length;
  if (bigCount <= 0) {
    autoSetTrump(room, roomId);
    return;
  }

  // 按该玩家大王后的第一张非王牌确定花色，并把那张牌一并亮出
  const suit = getSuitForNthJoker(player, bigCount) || SUITS[0];
  let autoCard = null;
  const bigIndexes = [];
  for (let i = 0; i < hand.length; i++) {
    if (hand[i].jokerType === 'big') bigIndexes.push(i);
  }
  if (bigIndexes.length > 0) {
    const useIdx = bigIndexes[Math.min(bigCount - 1, bigIndexes.length - 1)];
    for (let j = useIdx + 1; j < hand.length; j++) {
      const c = hand[j];
      if (!c.isJoker) { autoCard = c; break; }
    }
    if (!autoCard) {
      autoCard = hand.find(c => !c.isJoker) || null;
    }
  }

  gs.declarer = { playerIdx: idx, suit, jokerCount: bigCount };
  gs.declarerPlayerIdx = idx;
  gs.trumpSuit = suit;
  gs.bankerIndex = idx;
  gs.pendingDeclarer = null;
  gs._pendingJokerCount = bigCount;

  broadcastToRoom(roomId, {
    type: 'jokerDeclared',
    playerIndex: idx,
    playerName: player.name,
    suit,
    suitName: SUIT_NAMES[suit],
    jokerCount: bigCount,
    canCounter: bigCount < 2,
    autoCard
  });
  // 首次自动亮主：现在允许底牌公开（10秒）
  showBottomCardsPeekIfPending(room, roomId);

  scheduleDeclareFinalize(room, roomId);
}

function handleDeclareJoker(ws, _msg) {
  const room = rooms[ws.roomId];
  if (!room || !room.gameState) return;
  // 只有首局允许亮牌，后续局沿用上一局主花色
  if (!room.persistent.isFirstGame) {
    return sendTo(ws, { type: 'error', message: '本局沿用上一局的主花色，不能重新亮牌' });
  }
  if (room.gameState.phase !== 'declaring' && room.gameState.phase !== 'dealing') return;

  const gs = room.gameState;
  const playerIdx = room.players.findIndex(p => p.ws === ws || p.playerId === ws.playerId);
  if (playerIdx === -1) return;
  const player = room.players[playerIdx];
  const bigJokerCount = player.hand.filter(c => c.jokerType === 'big').length;
  if (bigJokerCount === 0) return sendTo(ws, { type: 'error', message: '没有大王，无法亮牌' });

  const currentDeclarerIdx = gs.declarerPlayerIdx ?? gs.pendingDeclarer;
  const isSameDeclarer = currentDeclarerIdx === playerIdx;

  // 计算本次亮牌张数
  let declareWithCount;

  if (currentDeclarerIdx !== null && currentDeclarerIdx !== undefined) {
    if (isSameDeclarer) {
      // 同一玩家递增亮牌：每次+1
      const prevCount = gs.declarer ? gs.declarer.jokerCount : (gs._pendingJokerCount || 0);
      declareWithCount = prevCount + 1;
      if (declareWithCount > bigJokerCount) {
        return sendTo(ws, { type: 'error', message: '大王数量不足' });
      }

      if (gs.declarer) {
        // 花色已确定，递增大王数量
        gs.declarer.jokerCount = declareWithCount;
        gs._pendingJokerCount = declareWithCount;

        // 根据第 declareWithCount 张大王后面的那张非王牌，重新确定主花色
        const newSuit = getSuitForNthJoker(player, declareWithCount) || gs.declarer.suit;
        gs.declarer.suit = newSuit;
        gs.trumpSuit = newSuit;

        // 计算当前第 declareWithCount 张大王后面的那张非王牌，用于前端展示
        let autoCard = null;
        const hand = player.hand || [];
        const bigIndexes = [];
        for (let i = 0; i < hand.length; i++) {
          if (hand[i].jokerType === 'big') bigIndexes.push(i);
        }
        if (bigIndexes.length > 0) {
          const useIdx = bigIndexes[Math.min(declareWithCount - 1, bigIndexes.length - 1)];
          for (let j = useIdx + 1; j < hand.length; j++) {
            const c = hand[j];
            if (!c.isJoker) { autoCard = c; break; }
          }
          if (!autoCard) {
            autoCard = hand.find(c => !c.isJoker) || null;
          }
        }

        scheduleDeclareFinalize(room, ws.roomId);

        broadcastToRoom(ws.roomId, {
          type: 'jokerDeclared',
          playerIndex: playerIdx,
          playerName: player.name,
          suit: gs.declarer.suit,
          suitName: SUIT_NAMES[gs.declarer.suit],
          jokerCount: declareWithCount,
          canCounter: false,
          autoCard
        });
        // 首次正式亮主：允许底牌公开（10秒）
        showBottomCardsPeekIfPending(room, ws.roomId);

        // 如果还有更多大王，通知可以继续亮
        if (bigJokerCount > declareWithCount) {
          sendTo(ws, {
            type: 'canDeclare',
            bigJokerCount,
            hasDeclarer: true,
            isSelfDeclarer: true,
            declarerJokerCount: declareWithCount
          });
          if (player.isBot) {
            setTimeout(() => tryBotAutoDeclareJoker(ws.roomId, playerIdx), 0);
          }
        }
        return;
      }

      // 仍在等待花色确定（pendingDeclarer），递增数量
      gs._pendingJokerCount = declareWithCount;
      broadcastToRoom(ws.roomId, {
        type: 'declareStarted',
        playerIndex: playerIdx,
        playerName: player.name,
        jokerCount: declareWithCount
      });
      return;
    } else {
      // 其他玩家反亮：需要2张大王
      if (bigJokerCount < 2) {
        return sendTo(ws, { type: 'error', message: '需要2张大王才能反亮牌' });
      }
      declareWithCount = 2;
      gs.declarer = null;
      gs.declarerPlayerIdx = null;
      gs.trumpSuit = null;
      gs.bankerIndex = -1;
      gs.pendingDeclarer = null;
      gs._pendingJokerCount = 0;
      clearDeclareTimer(gs);

      broadcastToRoom(ws.roomId, {
        type: 'counterDeclareStarted',
        playerIndex: playerIdx,
        playerName: player.name,
        jokerCount: declareWithCount
      });
    }
  } else {
    // 首次亮牌：用1张
    declareWithCount = 1;
    broadcastToRoom(ws.roomId, {
      type: 'declareStarted',
      playerIndex: playerIdx,
      playerName: player.name,
      jokerCount: declareWithCount
    });
  }

  gs._pendingJokerCount = declareWithCount;

  if (gs.phase === 'dealing') {
    gs.pendingDeclarer = playerIdx;
  } else {
    // 发牌已结束：根据第 declareWithCount 张大王后的第一张非王牌确定花色
    const suit = getSuitForNthJoker(player, declareWithCount) || SUITS[0];

    gs.declarer = { playerIdx, suit, jokerCount: declareWithCount };
    gs.declarerPlayerIdx = playerIdx;
    gs.trumpSuit = suit;
    gs.bankerIndex = playerIdx;
    gs.pendingDeclarer = null;

    // 计算当前第 declareWithCount 张大王后面的那张非王牌，用于前端展示
    let autoCard = null;
    const hand = player.hand || [];
    const bigIndexes = [];
    for (let i = 0; i < hand.length; i++) {
      if (hand[i].jokerType === 'big') bigIndexes.push(i);
    }
    if (bigIndexes.length > 0) {
      const useIdx = bigIndexes[Math.min(declareWithCount - 1, bigIndexes.length - 1)];
      for (let j = useIdx + 1; j < hand.length; j++) {
        const c = hand[j];
        if (!c.isJoker) { autoCard = c; break; }
      }
      if (!autoCard) {
        autoCard = hand.find(c => !c.isJoker) || null;
      }
    }

    scheduleDeclareFinalize(room, ws.roomId);

    broadcastToRoom(ws.roomId, {
      type: 'jokerDeclared',
      playerIndex: playerIdx,
      playerName: player.name,
      suit,
      suitName: SUIT_NAMES[suit],
      jokerCount: declareWithCount,
      canCounter: declareWithCount < 2,
      autoCard
    });
    // 亮主确定花色后：允许底牌公开（10秒）
    showBottomCardsPeekIfPending(room, ws.roomId);

    // 如果还有更多大王，通知可以继续亮
    if (bigJokerCount > declareWithCount) {
      sendTo(ws, {
        type: 'canDeclare',
        bigJokerCount,
        hasDeclarer: true,
        isSelfDeclarer: true,
        declarerJokerCount: declareWithCount
      });
      if (player.isBot) {
        setTimeout(() => tryBotAutoDeclareJoker(ws.roomId, playerIdx), 0);
      }
    }
  }
}

function finalizeDeclare(room, roomId) {
  const gs = room.gameState;
  if (!gs || gs.phase !== 'declaring') return;
  if (gs._declareFinalized) return;
  gs._declareFinalized = true;
  clearDeclareTimer(gs);

  // 首局亮主确定后，保存到 persistent
  if (room.persistent.isFirstGame) {
    room.persistent.trumpSuit = gs.trumpSuit;
    room.persistent.bankerIndex = gs.bankerIndex;
    room.persistent.isFirstGame = false;
  }

  broadcastToRoom(roomId, {
    type: 'declareFinal',
    trumpSuit: gs.trumpSuit,
    trumpSuitName: SUIT_NAMES[gs.trumpSuit],
    bankerIndex: gs.bankerIndex,
    bankerName: room.players[gs.bankerIndex].name
  });
  setTimeout(() => startBurying(room, roomId), 1500);
}

function handleSkipDeclare(ws) {
  const room = rooms[ws.roomId];
  if (!room || !room.gameState) return;
  if (room.gameState.phase !== 'declaring' && room.gameState.phase !== 'dealing') return;
  room.gameState.declareCount = (room.gameState.declareCount || 0) + 1;
  if (room.gameState.declareCount >= 4 && !room.gameState.declarer) {
    clearDeclareTimer(room.gameState);
    autoSetTrump(room, ws.roomId);
  }
}

function startBurying(room, roomId) {
  const gs = room.gameState;
  if (!gs) return;
  if (gs._bottomCardsDealt) {
    // 底牌已发过但扣底未完成时，补触发自动扣底（防止卡住）
    if (gs.phase === 'burying') scheduleAutoBuryForBanker(room, roomId);
    return;
  }
  gs._bottomCardsDealt = true;
  gs.phase = 'burying';

  const bankerIdx = gs.bankerIndex;
  const banker = room.players[bankerIdx];
  if (!banker) {
    console.error('开始扣底失败：庄家不存在', { roomId, bankerIndex: bankerIdx });
    return;
  }
  banker.hand.push(...gs.bottomCards);

  sendTo(banker.ws, {
    type: 'startBurying',
    hand: banker.hand,
    trumpSuit: gs.trumpSuit,
    trumpSuitName: SUIT_NAMES[gs.trumpSuit]
  });

  room.players.forEach((p, i) => {
    if (i !== bankerIdx) {
      sendTo(p.ws, {
        type: 'waitingBurying',
        bankerName: banker.name,
        trumpSuit: gs.trumpSuit,
        trumpSuitName: SUIT_NAMES[gs.trumpSuit]
      });
    }
  });

  // 庄家托管或机器人：自动扣底（失败会重试）
  if (banker.isBot || banker.autoPlay) {
    scheduleAutoBuryForBanker(room, roomId);
  }
}

function scheduleAutoBuryForBanker(room, roomId, delayMs = 2000, attempt = 0) {
  const gs = room.gameState;
  if (!gs || gs.phase !== 'burying') return;
  const banker = room.players[gs.bankerIndex];
  if (!banker || (!banker.isBot && !banker.autoPlay)) return;

  if (gs._autoBuryTimer) clearTimeout(gs._autoBuryTimer);
  gs._autoBuryTimer = setTimeout(() => {
    gs._autoBuryTimer = null;
    if (!room.gameState || room.gameState.phase !== 'burying') return;
    const ok = tryAutoBuryBanker(room, roomId);
    if (!ok && attempt < 5) {
      console.warn('自动扣底失败，准备重试', { roomId, attempt: attempt + 1 });
      scheduleAutoBuryForBanker(room, roomId, 1500, attempt + 1);
    } else if (!ok) {
      const bankerNow = room.players[room.gameState.bankerIndex];
      console.error('自动扣底失败，已达最大重试', {
        roomId,
        banker: bankerNow && bankerNow.name,
        handSize: bankerNow && bankerNow.hand ? bankerNow.hand.length : 0
      });
    }
  }, delayMs);
}

function tryAutoBuryBanker(room, _roomId) {
  const gs = room.gameState;
  if (!gs || gs.phase !== 'burying') return false;
  const banker = room.players[gs.bankerIndex];
  if (!banker || !banker.ws) return false;
  const autoCards = getAutoBuryCards(banker, gs);
  if (!autoCards || autoCards.length !== 6) return false;
  return handleBuryCards(banker.ws, { cardIds: autoCards });
}

function handleBuryCards(ws, msg) {
  const room = rooms[ws.roomId];
  if (!room || !room.gameState || room.gameState.phase !== 'burying') return false;

  const playerIdx = room.players.findIndex(p => p.ws === ws || p.playerId === ws.playerId);
  if (playerIdx === -1) return false;
  if (playerIdx !== room.gameState.bankerIndex) {
    sendTo(ws, { type: 'error', message: '只有庄家才能扣底牌' });
    return false;
  }

  const { cardIds } = msg || {};
  if (!Array.isArray(cardIds) || cardIds.length !== 6) {
    antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'huolong_invalid_bury', detail: '扣底张数异常' });
    sendTo(ws, { type: 'error', message: '必须选择6张底牌' });
    return false;
  }
  if (new Set(cardIds).size !== 6) {
    antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'huolong_invalid_bury', detail: '扣底包含重复牌 ID' });
    sendTo(ws, { type: 'error', message: '底牌选择存在重复，请重新选择' });
    return false;
  }

  const banker = room.players[playerIdx];
  const buryCards = cardIds.map(id => banker.hand.find(c => c.id === id)).filter(Boolean);
  if (buryCards.length !== 6) {
    antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'huolong_invalid_bury', detail: '扣底牌不在手牌中' });
    sendTo(ws, { type: 'error', message: '无效的牌，请重新选择' });
    return false;
  }

  const beforeLen = banker.hand.length;
  cardIds.forEach(id => {
    const i = banker.hand.findIndex(c => c.id === id);
    if (i !== -1) banker.hand.splice(i, 1);
  });
  if (banker.hand.length !== beforeLen - 6) {
    sendTo(ws, { type: 'error', message: '扣底失败：手牌扣除数量异常，请重新选择' });
    return false;
  }

  // 扣底确认成功后立即隐藏底牌明牌
  try { broadcastToRoom(ws.roomId, { type: 'hideBottomCards' }); } catch (_) {}

  if (room.gameState._autoBuryTimer) {
    clearTimeout(room.gameState._autoBuryTimer);
    room.gameState._autoBuryTimer = null;
  }

  room.gameState.bottomCards = buryCards;
  startJokerClaimPhase(room, ws.roomId);
  return true;
}

function buildJokerClaimStatus(room) {
  const choices = (room.gameState && room.gameState.jokerClaimChoices) || [];
  const decided = [];
  let pending = 0;
  choices.forEach((c, idx) => {
    if (c === null || c === undefined) {
      pending++;
    } else {
      decided.push({
        playerIndex: idx,
        playerName: room.players[idx] && room.players[idx].name
      });
    }
  });
  return { pending, decided };
}

function broadcastJokerClaimUpdate(room, roomId) {
  const status = buildJokerClaimStatus(room);
  broadcastToRoom(roomId, {
    type: 'jokerClaimUpdate',
    pendingCount: status.pending,
    decided: status.decided
  });
}

function scheduleBotJokerClaim(room, roomId, playerIdx) {
  const player = room.players[playerIdx];
  if (!player || (!player.isBot && !player.autoPlay)) return;
  setTimeout(() => {
    const r = rooms[roomId];
    if (!r || !r.gameState || r.gameState.phase !== 'jokerClaim') return;
    const choices = r.gameState.jokerClaimChoices || [];
    if (choices[playerIdx] !== null && choices[playerIdx] !== undefined) return;
    const amBankerTeam = getTeamOfPlayer(r, playerIdx) === getTeamOfPlayer(r, r.gameState.bankerIndex);
    const claimCount = getAutoJokerClaimCount(player, {
      trumpSuit: r.gameState.trumpSuit,
      currentLevel: r.gameState.currentLevel
    }, { amBankerTeam });
    applyJokerClaimChoice(r, roomId, playerIdx, claimCount, player.ws);
  }, 400 + playerIdx * 200);
}

function startJokerClaimPhase(room, roomId) {
  const gs = room.gameState;
  if (!gs) return;

  gs.phase = 'jokerClaim';
  gs.jokerClaimChoices = [null, null, null, null];
  // 庄家刚完成扣底，不再询问扣王，自动视为不扣
  if (gs.bankerIndex >= 0 && gs.bankerIndex < 4) {
    gs.jokerClaimChoices[gs.bankerIndex] = 0;
  }
  gs.currentTurn = gs.bankerIndex;
  gs.roundPlays = [];
  gs.playerRoundScores = gs.playerRoundScores || [0, 0, 0, 0];
  gs.playerScoreCards = gs.playerScoreCards || [[], [], [], []];

  const handCounts = room.players.map(p => p.hand.length);
  const status = buildJokerClaimStatus(room);

  const pending = gs.jokerClaimChoices.filter(c => c === null || c === undefined).length;
  if (pending === 0) {
    finalizeJokerClaimPhase(room, roomId);
    return;
  }

  room.players.forEach((p, i) => {
    sendTo(p.ws, {
      type: 'jokerClaimStart',
      bankerIndex: gs.bankerIndex,
      bankerName: room.players[gs.bankerIndex]?.name,
      hand: p.hand,
      trumpSuit: gs.trumpSuit,
      trumpSuitName: SUIT_NAMES[gs.trumpSuit],
      currentLevel: gs.currentLevel,
      playerRoundScores: gs.playerRoundScores,
      handCounts,
      ...bottomCardsClientPayload(gs, i),
      bigJokerCount: countBigJokersInHand(p),
      pendingCount: status.pending,
      decided: status.decided,
      bankerSkipsJokerClaim: true
    });
    if (i !== gs.bankerIndex) {
      scheduleBotJokerClaim(room, roomId, i);
    }
  });
}

function applyJokerClaimChoice(room, roomId, playerIdx, count, ws) {
  const gs = room.gameState;
  if (!gs || gs.phase !== 'jokerClaim') return false;

  if (!gs.jokerClaimChoices) gs.jokerClaimChoices = [null, null, null, null];
  if (gs.jokerClaimChoices[playerIdx] !== null && gs.jokerClaimChoices[playerIdx] !== undefined) {
    if (ws) sendTo(ws, { type: 'error', message: '您已选择过扣王' });
    return false;
  }

  if (playerIdx === gs.bankerIndex) {
    if (ws) sendTo(ws, { type: 'error', message: '庄家无需选择扣王' });
    return false;
  }

  const player = room.players[playerIdx];
  const bigCount = countBigJokersInHand(player);
  const n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n < 0 || n > bigCount) {
    if (ws) sendTo(ws, { type: 'error', message: '扣王张数不正确' });
    return false;
  }

  gs.jokerClaimChoices[playerIdx] = n;
  broadcastJokerClaimUpdate(room, roomId);

  const pending = gs.jokerClaimChoices.filter(c => c === null || c === undefined).length;
  if (pending > 0) return true;

  finalizeJokerClaimPhase(room, roomId);
  return true;
}

function handleJokerClaimChoice(ws, msg) {
  const room = rooms[ws.roomId];
  if (!room || !room.gameState || room.gameState.phase !== 'jokerClaim') {
    return sendTo(ws, { type: 'error', message: '当前不在扣王阶段' });
  }

  const playerIdx = room.players.findIndex(p => p.ws === ws || p.playerId === ws.playerId);
  if (playerIdx === -1) {
    return sendTo(ws, { type: 'error', message: '未在房间中' });
  }

  const count = msg && msg.count !== undefined ? msg.count : 0;
  applyJokerClaimChoice(room, ws.roomId, playerIdx, count, ws);
}

function finalizeJokerClaimPhase(room, roomId) {
  const gs = room.gameState;
  if (!gs || gs.phase !== 'jokerClaim') return;

  let bottom = [...(gs.bottomCards || [])];
  const results = [];

  for (let i = 0; i < room.players.length; i++) {
    const requested = gs.jokerClaimChoices[i] || 0;
    if (requested <= 0) continue;

    const player = room.players[i];
    const { taken, remaining } = pickCardsFromBottomForJokerClaim(
      bottom,
      requested,
      gs.trumpSuit,
      gs.currentLevel
    );
    bottom = remaining;
    if (taken.length > 0) {
      player.hand.push(...taken);
    }

    const jokersToBottom = takeBigJokersFromHand(player, requested);
    if (jokersToBottom.length > 0) {
      bottom.push(...jokersToBottom);
    }

    results.push({
      playerIndex: i,
      playerName: player?.name,
      requested,
      taken: taken.length,
      jokersToBottom: jokersToBottom.length
    });
  }

  gs.bottomCards = bottom;
  gs.phase = 'playing';
  gs.currentTurn = gs.bankerIndex;

  // Stage 93: 创建复盘记录（发牌定庄完成后）
  try {
    gs._replayRecord = replayStore.createMatchRecord({
      players: room.players.map((p, i) => ({
        seat: i,
        name: p.name || `Bot${i}`,
        isBot: !!p.isBot
      })),
      bankerSeat: gs.bankerIndex >= 0 ? gs.bankerIndex : 0,
      trumpSuit: gs.trumpSuit || '',
      trumpRank: gs.currentLevel || '',
      bottomCards: gs.bottomCards || [],
      initialHands: room.players.map(p => Array.isArray(p.hand) ? p.hand.slice() : []),
      roomId: roomId
    });
  } catch (err) {
    console.error('[replay] createMatchRecord 失败:', err.message || err);
    gs._replayRecord = null;
  }

  const handCounts = room.players.map(p => p.hand.length);

  room.players.forEach((p, i) => {
    sendTo(p.ws, {
      type: 'jokerClaimDone',
      results,
      bankerIndex: gs.bankerIndex,
      bankerName: room.players[gs.bankerIndex]?.name,
      currentTurn: gs.bankerIndex,
      hand: p.hand,
      trumpSuit: gs.trumpSuit,
      trumpSuitName: SUIT_NAMES[gs.trumpSuit],
      currentLevel: gs.currentLevel,
      playerRoundScores: gs.playerRoundScores,
      handCounts,
      ...bottomCardsClientPayload(gs, i)
    });
  });

  const firstTurnIdx = gs.currentTurn;
  const firstToPlay = room.players[firstTurnIdx];
  if (firstToPlay && (firstToPlay.isBot || firstToPlay.autoPlay)) {
    setTimeout(() => {
      const r = rooms[roomId];
      const g = r && r.gameState;
      if (!g || g.phase !== 'playing' || g.currentTurn !== firstTurnIdx) return;
      executeAutoPlay(r, roomId, firstTurnIdx);
    }, 1000);
  } else {
    schedulePlayTurnTimer(room, roomId);
  }
}

// 公开房单手出牌倒计时（默认 30 秒，超时自动托管出牌防恶意卡桌；熟人私人房不限时）
const HUOLONG_TURN_TIMEOUT_SEC = Math.max(0, parseInt(process.env.HUOLONG_TURN_TIMEOUT_SEC ?? '30', 10) || 0);

function clearPlayTurnTimer(gs) {
  if (gs && gs._playTurnTimer) {
    clearTimeout(gs._playTurnTimer);
    gs._playTurnTimer = null;
  }
}

function schedulePlayTurnTimer(room, roomId) {
  const gs = room && room.gameState;
  if (!gs) return;
  clearPlayTurnTimer(gs);
  if (HUOLONG_TURN_TIMEOUT_SEC <= 0 || room.isPrivate || gs.phase !== 'playing') return;
  const turnIdx = gs.currentTurn;
  const target = room.players[turnIdx];
  if (!target || target.isBot || target.autoPlay) return;

  broadcastToRoom(roomId, {
    type: 'turnTimer',
    currentTurn: turnIdx,
    timeoutSec: HUOLONG_TURN_TIMEOUT_SEC
  });

  gs._playTurnTimer = setTimeout(() => {
    const r = rooms[roomId];
    const g = r && r.gameState;
    if (!g || g.phase !== 'playing' || g.currentTurn !== turnIdx) return;
    const p = r.players[turnIdx];
    if (!p || p.isBot) return;
    p.autoPlay = true;
    sendTo(p.ws, { type: 'autoPlayToggle', enabled: true });
    addServerLog(r, roomId, `${p.name} 出牌超时，已自动托管`);
    executeAutoPlay(r, roomId, turnIdx);
  }, HUOLONG_TURN_TIMEOUT_SEC * 1000);
  gs._playTurnTimer.unref?.();
}

// ===================== 出牌逻辑 =====================
function handlePlayCards(ws, msg) {
  const room = rooms[ws.roomId];
  if (!room || !room.gameState || room.gameState.phase !== 'playing') return;

  const playerIdx = room.players.findIndex(p => p.ws === ws);
  if (playerIdx !== room.gameState.currentTurn) {
    antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'huolong_out_of_turn', detail: '非当前回合尝试出牌' });
    return sendTo(ws, { type: 'error', message: '还没到您的回合' });
  }

  const { cardIds } = msg || {};
  if (!Array.isArray(cardIds) || cardIds.length === 0) return sendTo(ws, { type: 'error', message: '请选择要出的牌' });
  if (new Set(cardIds).size !== cardIds.length) {
    antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'huolong_dup_cards', detail: '出牌包含重复牌 ID' });
    return sendTo(ws, { type: 'error', message: '出牌包含重复牌张，请重新选择' });
  }

  const player = room.players[playerIdx];
  const cards = cardIds.map(id => player.hand.find(c => c.id === id)).filter(Boolean);
  if (cards.length !== cardIds.length) {
    antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'huolong_card_not_in_hand', detail: '尝试打出不在手牌中的牌' });
    return sendTo(ws, { type: 'error', message: '牌不在手中' });
  }

  const gs = room.gameState;

  // 首家出牌验证：多张必须同花色同点数
  if (gs.roundPlays.length === 0 && cards.length > 1) {
    const first = cards[0];
    const allSame = cards.every(c => c.suit === first.suit && c.value === first.value);
    if (!allSame) {
      return sendTo(ws, { type: 'error', message: '首家出多张牌必须是相同花色和点数（如：两个红桃7）' });
    }
    if (cards.length > 3) {
      return sendTo(ws, { type: 'error', message: '最多出3张相同的牌' });
    }
  }

  // 跟牌张数验证
  if (gs.roundPlays.length > 0) {
    const firstCount = gs.roundPlays[0].cards.length;
    if (cards.length !== firstCount) {
      return sendTo(ws, { type: 'error', message: `需要出${firstCount}张牌` });
    }

    // 有相同花色必须出相同花色
    const leadCard = gs.roundPlays[0].cards[0];
    const leadIsMain = isMainCard(leadCard, gs.trumpSuit, gs.currentLevel);
    const leadSuit = leadIsMain ? '__main__' : leadCard.suit;

    const handMatchCards = player.hand.filter(c => {
      const isMain = isMainCard(c, gs.trumpSuit, gs.currentLevel);
      return leadIsMain ? isMain : (!isMain && c.suit === leadSuit);
    });

    if (handMatchCards.length > 0) {
      const playMatchCards = cards.filter(c => {
        const isMain = isMainCard(c, gs.trumpSuit, gs.currentLevel);
        return leadIsMain ? isMain : (!isMain && c.suit === leadSuit);
      });
      if (playMatchCards.length < Math.min(handMatchCards.length, cards.length)) {
        return sendTo(ws, { type: 'error', message: `有${leadIsMain ? '主牌' : SUIT_NAMES[leadSuit]}必须先出` });
      }
    }
  }

  // 所有合法性校验通过后再清除出牌倒计时，防止非法出牌误消计时器
  clearPlayTurnTimer(gs);

  // 从手牌移除
  cardIds.forEach(id => {
    const i = player.hand.findIndex(c => c.id === id);
    if (i !== -1) player.hand.splice(i, 1);
  });

  gs.roundPlays.push({ playerIndex: playerIdx, playerName: player.name, position: player.position, cards });
  recordPlayedHistory(gs, playerIdx, player, cards);

  room.players.forEach(p => {
    sendTo(p.ws, {
      type: 'cardsPlayed',
      playerIndex: playerIdx,
      playerName: player.name,
      position: player.position,
      cards,
      handCount: player.hand.length,
      roundCount: gs.roundPlays.length
    });
  });

  if (gs.roundPlays.length === 4) {
    setTimeout(() => {
      if (room.gameState !== gs) return;
      endRound(room, ws.roomId);
    }, 800);
  } else {
    // 出牌顺序：上家 → 左家 → 下家 → 右家（按物理座位顺序）
    gs.currentTurn = getNextPlayerBySeat(room, playerIdx);
    broadcastToRoom(ws.roomId, {
      type: 'nextTurn',
      currentTurn: gs.currentTurn,
      playerName: room.players[gs.currentTurn].name
    });

    // 如果下一个玩家已开启托管，自动出牌
    const nextPlayer = room.players[gs.currentTurn];
    if (nextPlayer && nextPlayer.autoPlay) {
      setTimeout(() => {
        if (room.gameState === gs && gs.phase === 'playing' && gs.currentTurn === room.players.indexOf(nextPlayer)) {
          executeAutoPlay(room, ws.roomId, gs.currentTurn);
        }
      }, 1000);
    } else {
      schedulePlayTurnTimer(room, ws.roomId);
    }
  }
}

// ===================== 托管自动出牌 =====================
function handleAutoPlay(ws) {
  const room = rooms[ws.roomId];
  if (!room) return;
  const player = room.players.find(p => p.ws === ws || p.playerId === ws.playerId);
  if (!player) return;

  player.autoPlay = !player.autoPlay;
  sendTo(ws, { type: 'autoPlayToggle', enabled: player.autoPlay });

  if (player.autoPlay) {
    addServerLog(room, ws.roomId, `${player.name} 开启了托管`);
    const gs = room.gameState;
    if (gs && gs.phase === 'burying' && room.players.indexOf(player) === gs.bankerIndex) {
      scheduleAutoBuryForBanker(room, ws.roomId, 800);
    } else if (gs && gs.phase === 'playing') {
      const playerIdx = room.players.indexOf(player);
      if (gs.currentTurn === playerIdx) {
        setTimeout(() => {
          if (room.gameState === gs && gs.phase === 'playing' && gs.currentTurn === playerIdx) {
            executeAutoPlay(room, ws.roomId, playerIdx);
          }
        }, 800);
      }
    }
  } else {
    addServerLog(room, ws.roomId, `${player.name} 取消了托管`);
  }
}

function addServerLog(room, roomId, message) {
  broadcastToRoom(roomId, { type: 'chat', playerName: '系统', message });
}

// ===================== AI 全局事件循环监控与两级降级阀 =====================
const eventLoopHistogram = monitorEventLoopDelay({ resolution: 20 });
eventLoopHistogram.enable();
let aiLoadLevel = 0; // 0=正常 1=轻度降级 2=重度降级
let aiLoadLowStreak = 0;
let lastEventLoopLagMs = 0; // 最近一次 1s 窗口 P95 事件循环延迟，供 hint-ai Stage90 降级阀使用

function getEffectiveAiBudget(role) {
  const level = aiLoadLevel;
  if (role === 'bot') {
    if (level >= 2) return { isVip: false, worldCount: 0, maxThinkMs: 0 };
    if (level === 1) return { isVip: true, worldCount: 4, maxThinkMs: 4 };
    return { isVip: true, worldCount: 10, maxThinkMs: 8 };
  }
  if (level >= 2) return { isVip: true, worldCount: 4, maxThinkMs: 4 };
  if (level === 1) return { isVip: true, worldCount: 8, maxThinkMs: 8 };
  return { isVip: true, worldCount: 18, maxThinkMs: 18 };
}

const aiLoadTimer = setInterval(() => {
  const elLagMs = eventLoopHistogram.percentile(95) / 1e6;
  lastEventLoopLagMs = Number.isFinite(elLagMs) ? Math.max(0, elLagMs) : 0;
  eventLoopHistogram.reset();
  if (elLagMs >= 80) {
    aiLoadLevel = 2;
    aiLoadLowStreak = 0;
  } else if (elLagMs >= 40) {
    aiLoadLevel = Math.max(aiLoadLevel, 1);
    aiLoadLowStreak = 0;
  } else if (elLagMs < 25) {
    aiLoadLowStreak++;
    if (aiLoadLowStreak >= 3 && aiLoadLevel > 0) {
      aiLoadLevel--;
      aiLoadLowStreak = 0;
    }
  } else {
    aiLoadLowStreak = 0;
  }
}, 1000);
aiLoadTimer.unref?.();

function executeAutoPlay(room, roomId, playerIdx) {
  const gs = room.gameState;
  if (!gs || gs.phase !== 'playing' || gs.currentTurn !== playerIdx) return;
  clearPlayTurnTimer(gs);

  const player = room.players[playerIdx];
  if (!player || player.hand.length === 0) return;

  const hintGs = buildPublicHintGs(room, gs, playerIdx);
  let cardIds = getHintCards(player, hintGs, getEffectiveAiBudget('bot')).cardIds;
  if (!Array.isArray(cardIds) || cardIds.length === 0) {
    cardIds = getAutoPlayCards(player, gs);
  }
  if (!cardIds || cardIds.length === 0) return;

  // 模拟出牌（复用 handlePlayCards 的内部逻辑）
  const cards = cardIds.map(id => player.hand.find(c => c.id === id)).filter(Boolean);
  cardIds.forEach(id => {
    const i = player.hand.findIndex(c => c.id === id);
    if (i !== -1) player.hand.splice(i, 1);
  });

  gs.roundPlays.push({ playerIndex: playerIdx, playerName: player.name, position: player.position, cards });
  recordPlayedHistory(gs, playerIdx, player, cards);

  room.players.forEach(p => {
    sendTo(p.ws, {
      type: 'cardsPlayed',
      playerIndex: playerIdx,
      playerName: player.name,
      position: player.position,
      cards,
      handCount: player.hand.length,
      roundCount: gs.roundPlays.length
    });
  });

  if (gs.roundPlays.length === 4) {
    setTimeout(() => {
      if (room.gameState !== gs) return;
      endRound(room, roomId);
    }, 800);
  } else {
    // 使用与正常出牌相同的物理座位顺序（固定逆时针）
    gs.currentTurn = getNextPlayerBySeat(room, playerIdx);
    broadcastToRoom(roomId, {
      type: 'nextTurn',
      currentTurn: gs.currentTurn,
      playerName: room.players[gs.currentTurn].name
    });

    const nextPlayer = room.players[gs.currentTurn];
    if (nextPlayer && nextPlayer.autoPlay) {
      setTimeout(() => {
        if (room.gameState === gs && gs.phase === 'playing' && gs.currentTurn === room.players.indexOf(nextPlayer)) {
          executeAutoPlay(room, roomId, gs.currentTurn);
        }
      }, 1000);
    } else {
      schedulePlayTurnTimer(room, roomId);
    }
  }
}

// 每墩与单局结算已拆至 ./settlement.js
const { endRound } = createSettlementHandlers({
  GAME,
  userStore,
  broadcastToRoom,
  broadcastRoomList,
  mapPlayersForClient,
  clearPlayTurnTimer,
  schedulePlayTurnTimer,
  executeAutoPlay,
  replayStore  // Stage 93: 复盘存储
});

function handleChat(ws, msg) {
  const room = rooms[ws.roomId];
  if (!room) return;
  const player = room.players.find(p => p.ws === ws || p.playerId === ws.playerId);
  if (!player) return;

  const text = String((msg && msg.message) || '').trim().slice(0, 80);
  if (!text) return;

  const now = Date.now();
  if (player._lastChatAt && (now - player._lastChatAt) < 1500) return;
  player._lastChatAt = now;

  broadcastToRoom(ws.roomId, {
    type: 'chat',
    playerName: player.name || ws.playerName || '匿名',
    message: text
  });
}

function handleQuickChat(ws, data) {
  const room = rooms[ws.roomId];
  if (!room) return;
  const phraseId = String((data && data.phraseId) || '').trim();
  if (!Object.prototype.hasOwnProperty.call(QUICK_CHAT_PHRASES, phraseId)) return;
  const now = Date.now();

  if (ws.isSpectator) {
    const spec = Array.isArray(room.spectators) ? room.spectators.find(s => s && s.ws === ws) : null;
    if (!spec) return;
    if (spec.lastQuickChatAt && (now - spec.lastQuickChatAt) < 3000) return;
    spec.lastQuickChatAt = now;
    broadcastToRoom(ws.roomId, {
      type: 'quickChat',
      position: 'top',
      playerName: `[观战] ${spec.name}`,
      isSpectator: true,
      phraseId,
      text: QUICK_CHAT_PHRASES[phraseId]
    });
    return;
  }

  const player = room.players.find(p => p.ws === ws || p.playerId === ws.playerId);
  if (!player) return;

  if (player._lastQuickChatAt && (now - player._lastQuickChatAt) < 3000) return;
  player._lastQuickChatAt = now;

  broadcastToRoom(ws.roomId, {
    type: 'quickChat',
    position: player.position,
    playerName: player.name,
    phraseId,
    text: QUICK_CHAT_PHRASES[phraseId]
  });
}

function recordPlayedHistory(gs, playerIdx, player, cards) {
  if (!gs || !Array.isArray(cards) || cards.length === 0) return;
  gs.playedHistory = gs.playedHistory || [];
  const leadCard = (gs.roundPlays && gs.roundPlays[0] && gs.roundPlays[0].cards && gs.roundPlays[0].cards[0]) || cards[0];
  const leadIsMain = isMainCard(leadCard, gs.trumpSuit, gs.currentLevel);
  gs.playedHistory.push({
    playerIndex: playerIdx,
    position: player && player.position ? player.position : '',
    leadSuit: leadIsMain ? '__main__' : leadCard.suit,
    leadIsMain,
    leadCount: (gs.roundPlays && gs.roundPlays[0] && gs.roundPlays[0].cards) ? gs.roundPlays[0].cards.length : cards.length,
    cards: cards.map(c => ({ id: c.id, suit: c.suit, value: c.value, score: c.score, isJoker: c.isJoker, jokerType: c.jokerType }))
  });
}

function buildPublicHintGs(room, gs, playerIdx) {
  // 严格仅传入公开牌桌与玩家本人合法可见的信息，杜绝透视他人手牌或隐藏底牌
  const bottomPayload = bottomCardsClientPayload(gs, playerIdx);
  const handCounts = {};
  room.players.forEach((p) => {
    if (p && p.position) handCounts[p.position] = Array.isArray(p.hand) ? p.hand.length : 0;
  });
  const bankerPlayer = (typeof gs.bankerIndex === 'number' && gs.bankerIndex >= 0) ? room.players[gs.bankerIndex] : null;
  return {
    trumpSuit: gs.trumpSuit,
    currentLevel: gs.currentLevel,
    roundPlays: gs.roundPlays,
    playedHistory: gs.playedHistory || [],
    idleScore: gs.idleScore || 0,
    bankerPosition: bankerPlayer ? bankerPlayer.position : null,
    handCounts,
    eventLoopLagMs: Number.isFinite(lastEventLoopLagMs) ? lastEventLoopLagMs : 0,
    visibleBottomCards: bottomPayload.bottomVisible ? bottomPayload.peekBottomCards : null,
    bottomBigJokers: bottomPayload.bottomVisible && Array.isArray(bottomPayload.peekBottomCards)
      ? bottomPayload.peekBottomCards.filter(c => c && c.jokerType === 'big').length
      : 0
  };
}

function handleRequestHint(ws) {
  const room = rooms[ws.roomId];
  const gs = room && room.gameState;
  if (!room || !gs || gs.phase !== 'playing') return;

  const playerIdx = room.players.findIndex(p => p.ws === ws || p.playerId === ws.playerId);
  if (playerIdx === -1 || playerIdx !== gs.currentTurn) return;

  const player = room.players[playerIdx];
  if (!player || !Array.isArray(player.hand) || player.hand.length === 0) return;

  const now = Date.now();
  if (player._lastHintAt && (now - player._lastHintAt) < 1000) return;
  player._lastHintAt = now;

  const uname = String(player.accountUsername || player.name || '').trim();
  const found = uname ? userStore.findUserByName(uname) : null;
  const isVip = !!(found && found.user && found.user.vip);

  const hintGs = buildPublicHintGs(room, gs, playerIdx);
  const hintBudget = getEffectiveAiBudget('vip');
  const { cardIds, strategy, analysis } = getHintCards(player, hintGs, {
    isVip: isVip && hintBudget.isVip,
    maxThinkMs: hintBudget.maxThinkMs,
    worldCount: hintBudget.worldCount
  });
  sendTo(ws, {
    type: 'playHint',
    cardIds,
    strategy,
    analysis: isVip ? analysis : null
  });
}

// ===================== 投降 / 协商散局 / 强制逃跑 =====================
function clearExitVoteTimer(gs) {
  if (gs && gs.activeVote && gs.activeVote.timer) {
    clearTimeout(gs.activeVote.timer);
    gs.activeVote.timer = null;
  }
  if (gs) gs.activeVote = null;
}

function clearAllGameTimers(gs, players) {
  if (gs) {
    if (gs.dealTimer) {
      clearInterval(gs.dealTimer);
      gs.dealTimer = null;
    }
    if (gs.declareTimer) {
      clearTimeout(gs.declareTimer);
      gs.declareTimer = null;
    }
    clearPlayTurnTimer(gs);
    clearExitVoteTimer(gs);
  }
  if (Array.isArray(players)) {
    players.forEach((p) => {
      if (p && p._trusteeInterval) {
        clearInterval(p._trusteeInterval);
        delete p._trusteeInterval;
      }
    });
  }
}

function executeExitVote(room, roomId, mode, initiatorIdx, initiatorName) {
  const gs = room && room.gameState;
  if (!room || !gs) return;

  clearAllGameTimers(gs, room.players);

  const per = room.persistent;
  const playersSnapshot = room.players.slice();
  const hasOtherHumans = shouldApplyDisconnectScore(playersSnapshot, playersSnapshot[initiatorIdx]);

  if (mode === 'surrender') {
    const initiatorTeamId = getTeamOfPlayer(room, initiatorIdx);
    const winnerTeamId = 1 - initiatorTeamId;
    const bankerIdx = typeof gs.bankerIndex === 'number' && gs.bankerIndex >= 0 ? gs.bankerIndex : 0;
    const bankerTeamId = getTeamOfPlayer(room, bankerIdx);
    const winnerTeamIsIdle = winnerTeamId !== bankerTeamId;

    const scoreChanges = {};
    if (hasOtherHumans) {
      per.scores[winnerTeamId] = (per.scores[winnerTeamId] || 0) + 10;
      per.scores[initiatorTeamId] = (per.scores[initiatorTeamId] || 0) - 10;
      playersSnapshot.forEach((p, idx) => {
        if (!p || !p.name || p.isBot) return;
        const delta = getTeamOfPlayer(room, idx) === winnerTeamId ? 10 : -10;
        userStore.adjustUserScore(p.name, delta);
        scoreChanges[p.name] = delta;
      });
    }
    try {
      if (typeof userStore.recordMatch === 'function') {
        userStore.recordMatch({
          game: GAME,
          roomId,
          winner: winnerTeamIsIdle ? 'idle' : 'banker',
          players: playersSnapshot.map(p => ({ name: p.name, position: p.position, isBot: !!p.isBot })),
          scoreChanges
        });
      }
      if (typeof userStore.checkMatchAchievements === 'function') {
        playersSnapshot.forEach((p, idx) => {
          if (!p || !p.name || p.isBot) return;
          userStore.checkMatchAchievements(p.name, {
            game: GAME,
            won: getTeamOfPlayer(room, idx) === winnerTeamId
          });
        });
      }
    } catch (e) {
      console.error('记录投降战绩失败', { roomId, error: e.message });
    }

    if (typeof gs.bankerIndex === 'number' && gs.bankerIndex >= 0) {
      per.bankerIndex = winnerTeamIsIdle ? getNextPlayerBySeat(room, bankerIdx) : getPartnerIndex(room, bankerIdx);
      per.isFirstGame = false;
      if (gs.trumpSuit) per.trumpSuit = gs.trumpSuit;
    }

    room.status = 'waiting';
    room.gameState = null;
    room.players.forEach(p => { p.autoPlay = false; });

    const scoreDesc = hasOtherHumans ? '（负方各 -10 分，胜方各 +10 分）' : '（纯人机局不扣分）';
    broadcastToRoom(roomId, {
      type: 'gameAborted',
      reason: 'surrender',
      winnerTeam: winnerTeamIsIdle ? 'idle' : 'banker',
      scoreChanges,
      message: `${initiatorName} 所在队伍已投降${scoreDesc}`
    });
  } else {
    room.status = 'waiting';
    room.gameState = null;
    room.players.forEach(p => { p.autoPlay = false; });

    broadcastToRoom(roomId, {
      type: 'gameAborted',
      reason: 'abort',
      message: '全桌已同意协商散局，本局无积分变动'
    });
  }

  broadcastRoomList();
}

function handleRequestExitVote(ws, msg) {
  const room = rooms[ws.roomId];
  const gs = room && room.gameState;
  if (!room || room.status !== 'playing' || !gs || gs.phase === 'end') return;

  const playerIdx = room.players.findIndex(p => p.ws === ws || p.playerId === ws.playerId);
  if (playerIdx === -1) return;
  const player = room.players[playerIdx];

  const mode = msg && (msg.mode === 'surrender' || msg.mode === 'abort') ? msg.mode : null;
  if (!mode) return sendTo(ws, { type: 'error', message: '无效的退出方式' });

  if (gs.activeVote) {
    return sendTo(ws, { type: 'error', message: '当前已有退出投票正在进行，请稍候' });
  }

  const now = Date.now();
  gs._voteCounts = gs._voteCounts || {};
  gs._voteCooldownUntil = gs._voteCooldownUntil || {};
  const uname = player.name;

  if ((gs._voteCounts[uname] || 0) >= 2) {
    return sendTo(ws, { type: 'error', message: '本局发起投票次数已达上限（最多 2 次）' });
  }
  if (gs._voteCooldownUntil[uname] && now < gs._voteCooldownUntil[uname]) {
    const waitSec = Math.ceil((gs._voteCooldownUntil[uname] - now) / 1000);
    return sendTo(ws, { type: 'error', message: `投票冷却中，请 ${waitSec} 秒后再试` });
  }

  const requiredVoters = [];
  if (mode === 'surrender') {
    const partnerIdx = getPartnerIndex(room, playerIdx);
    const partner = room.players[partnerIdx];
    if (partner && !partner.isBot && partnerIdx !== playerIdx) {
      requiredVoters.push(partnerIdx);
    }
  } else {
    room.players.forEach((p, idx) => {
      if (idx !== playerIdx && p && !p.isBot) requiredVoters.push(idx);
    });
  }

  gs._voteCounts[uname] = (gs._voteCounts[uname] || 0) + 1;

  if (requiredVoters.length === 0) {
    executeExitVote(room, ws.roomId, mode, playerIdx, player.name);
    return;
  }

  const expiresAt = now + 20000;
  const vote = {
    mode,
    initiatorIdx: playerIdx,
    initiatorName: player.name,
    initiatorPosition: player.position,
    requiredVoters,
    agreed: new Set(),
    expiresAt,
    timer: setTimeout(() => {
      if (gs.activeVote !== vote) return;
      gs.activeVote = null;
      gs._voteCooldownUntil[uname] = Date.now() + 60000;
      broadcastToRoom(ws.roomId, {
        type: 'exitVoteEnded',
        passed: false,
        mode,
        message: `${player.name} 发起的${mode === 'surrender' ? '本队投降' : '协商散局'}已超时未通过`
      });
    }, 20000)
  };
  gs.activeVote = vote;

  broadcastToRoom(ws.roomId, {
    type: 'exitVoteStarted',
    mode,
    initiatorName: player.name,
    initiatorPosition: player.position,
    requiredVoters,
    agreedCount: 0,
    agreedList: [],
    totalRequired: requiredVoters.length,
    expiresAt
  });
}

function handleRespondExitVote(ws, msg) {
  const room = rooms[ws.roomId];
  const gs = room && room.gameState;
  const vote = gs && gs.activeVote;
  if (!room || !gs || !vote) return;

  const playerIdx = room.players.findIndex(p => p.ws === ws || p.playerId === ws.playerId);
  if (playerIdx === -1) return;
  if (!vote.requiredVoters.includes(playerIdx)) {
    return sendTo(ws, { type: 'error', message: '您无需参与本次投票表决' });
  }
  if (vote.agreed.has(playerIdx)) return;

  const player = room.players[playerIdx];
  const agree = !!(msg && msg.agree);

  if (!agree) {
    const mode = vote.mode;
    const initiatorName = vote.initiatorName;
    clearExitVoteTimer(gs);
    gs._voteCooldownUntil = gs._voteCooldownUntil || {};
    gs._voteCooldownUntil[initiatorName] = Date.now() + 60000;
    broadcastToRoom(ws.roomId, {
      type: 'exitVoteEnded',
      passed: false,
      mode,
      rejectedBy: player.name,
      message: `${player.name} 拒绝了 ${initiatorName} 的${mode === 'surrender' ? '投降请求' : '协商散局请求'}，对局继续`
    });
    return;
  }

  vote.agreed.add(playerIdx);
  if (vote.agreed.size >= vote.requiredVoters.length) {
    const { mode, initiatorIdx, initiatorName } = vote;
    clearExitVoteTimer(gs);
    executeExitVote(room, ws.roomId, mode, initiatorIdx, initiatorName);
    return;
  }

  broadcastToRoom(ws.roomId, {
    type: 'exitVoteUpdated',
    mode: vote.mode,
    agreedCount: vote.agreed.size,
    agreedList: Array.from(vote.agreed),
    totalRequired: vote.requiredVoters.length
  });
}

function handleForceEscape(ws) {
  if (!ws.roomId) return;
  const room = rooms[ws.roomId];
  if (!room || room.status !== 'playing') {
    return handleLeaveRoom(ws);
  }
  const player = room.players.find(p => p.ws === ws || (ws.playerId && p.playerId === ws.playerId));
  const hasOtherHumans = shouldApplyDisconnectScore(room.players, player);
  sendTo(ws, {
    type: 'forceReturnLobby',
    message: hasOtherHumans ? '您已强制逃跑（-300 分，其余真人各 +100 分）' : '您已退出人机对局（不扣分）'
  });
  handleLeaveRoom(ws);
}

// ===================== 启动服务器 =====================
ensureAllUsersDealWeight();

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

  function createInviteRoom(creator) {
    const id = allocatePrivateRoomId();
    if (!id) return null;
    rooms[id] = createRoomRecord(id, { isPrivate: true, password: '', creator: creator || null });
    return id;
  }

  return { name: 'huolong', wss, rooms, getAllRooms, checkReconnect, createInviteRoom };
}

module.exports = { attach };
