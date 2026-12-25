// ===================== 游戏页面逻辑 =====================

const params = new URLSearchParams(location.search);
const roomId = parseInt(params.get('roomId')) || parseInt(sessionStorage.getItem('hl_room_id'));
const isSpectateMode = params.get('spectate') === '1';
let myName = getPlayerName() || '';
const myPosition = sessionStorage.getItem('hl_position') || 'bottom';

// 游戏状态
let gameState = {
  phase: 'waiting',       // waiting / declaring / burying / jokerClaim / playing / end
  myIndex: -1,
  myHand: [],
  selectedCardIds: new Set(),
  players: [],            // [{name, position}]
  trumpSuit: null,
  currentLevel: '3',
  currentTurn: -1,
  bankerIndex: -1,
  idleScore: 0,
  playedCards: {},        // position -> cards[]
  lastRoundPlays: null,
  lastRoundWinner: -1,
  bottomHasBigJoker: false,
  peekBottomCards: null,
  bottomVisible: false,
  playerRoundScores: [0, 0, 0, 0],
  playerScoreCards: [[], [], [], []],
  usedCardIds: new Set(),
  usedCardsById: {}, // cardId -> card
  roundLeadCount: null   // 本轮首家出牌张数；null 表示本轮尚未有人出牌
};

let burySelectedIds = new Set();
let socket;
let isAutoPlay = false;
// 出牌提交防连点：从发出 playCards 到收到 cardsPlayed/error（或超时兜底）期间锁定按钮
let playSubmitPending = false;
let playSubmitTimer = null;
let burySubmitPending = false;
// 断线重连倒计时：playerName -> { timerId, remain }
let disconnectCountdowns = {};
let bottomPeekTimer = null;
// 出牌 30 秒倒计时与智能提示防连点
let turnCountdownTimer = null;
let turnCountdownBaseText = '';
let playHintCooldownUntil = 0;
let playHintCooldownTimer = null;
let vipHintBannerTimer = null;
let gameEndRevealTimer = null;
let hasShownDeclareFx = false;
let trickGatherTimer = null;
const HAND_SORT_STORAGE_KEY = 'hl_hand_sort_mode';
const HAND_SORT_ORDER = ['suit', 'power', 'type'];
const HAND_SORT_LABELS = { suit: '🗂️ 花色', power: '🗂️ 牌力', type: '🗂️ 牌型' };
let handSortMode = (() => {
  try {
    const saved = localStorage.getItem(HAND_SORT_STORAGE_KEY);
    if (HAND_SORT_ORDER.includes(saved)) return saved;
  } catch (_) {}
  return 'suit';
})();

const ANIM_SPEED_STORAGE_KEY = 'hl_anim_speed';
let hlAnimSpeed = (() => {
  try {
    const v = localStorage.getItem(ANIM_SPEED_STORAGE_KEY);
    if (v === 'normal' || v === 'fast' || v === 'off') return v;
  } catch (_) {}
  return 'normal';
})();

const handDragState = {
  active: false,
  pointerId: null,
  startIdx: -1,
  curIdx: -1,
  startX: 0,
  startY: 0,
  isDragging: false,
  targetSelect: true,
  mode: null // 'bury' | 'play'
};

function playSoundFx(method) {
  try {
    if (typeof SoundFX !== 'undefined' && SoundFX && typeof SoundFX[method] === 'function') {
      SoundFX[method]();
    }
  } catch (_) {}
}

function clearPlayTurnCountdown() {
  if (turnCountdownTimer) {
    clearInterval(turnCountdownTimer);
    turnCountdownTimer = null;
  }
}

function startPlayTurnCountdown(turnIdx, timeoutSec) {
  clearPlayTurnCountdown();
  const sec = Number(timeoutSec);
  if (!Number.isFinite(sec) || sec <= 0) return;
  if (gameState.phase !== 'playing') return;

  const isMyTurn = turnIdx === gameState.myIndex;
  const player = gameState.players && gameState.players[turnIdx];
  turnCountdownBaseText = isMyTurn
    ? '轮到您出牌！'
    : `等待 ${(player && player.name) || '玩家'} 出牌`;

  let remain = Math.round(sec);
  const renderTick = () => {
    if (gameState.phase !== 'playing' || gameState.currentTurn !== turnIdx) {
      clearPlayTurnCountdown();
      return;
    }
    const el = document.getElementById('turnIndicator');
    if (el) el.textContent = `${turnCountdownBaseText}（${remain}s）`;
    if (isMyTurn && remain >= 1 && remain <= 5) {
      playSoundFx('playTick');
    }
    if (remain <= 0) {
      clearPlayTurnCountdown();
    }
    remain -= 1;
  };

  renderTick();
  turnCountdownTimer = setInterval(renderTick, 1000);
}

// 位置视角映射（相对于我的位置）
function getRelativeSlot(serverPos) {
  const order = ['bottom', 'right', 'top', 'left'];
  const myIdx = order.indexOf(myPosition);
  const posIdx = order.indexOf(serverPos);
  if (posIdx === -1) return 'bottom';
  const diff = (posIdx - myIdx + 4) % 4;
  return order[diff];
}

function redirectToLobby() {
  // 防止玩家手输 index.html：服务器要求带有大厅令牌（t）
  authFetch('/api/roomAccess', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ game: 'huolong', target: 'home' })
  })
    .then(r => r.json().catch(() => ({})))
    .then(data => {
      if (data && data.ok === true && data.token) {
        location.href = `index.html?t=${encodeURIComponent(data.token)}`;
      } else {
        location.href = '/login.html';
      }
    })
    .catch(() => { location.href = '/login.html'; });
}

// ===================== 初始化 =====================
window.addEventListener('DOMContentLoaded', () => {
  sessionStorage.removeItem('hl_navigating_to_game');
  try { applyThemeFromUser(); } catch (_) {}

  try {
    const raw = sessionStorage.getItem('site_user');
    if (!raw) { location.href = '/login.html'; return; }
    const info = JSON.parse(raw);
    if (!info || !info.username) { location.href = '/login.html'; return; }
    myName = String(info.username);
    setPlayerName(myName);
  } catch (_) {
    location.href = '/login.html';
    return;
  }

  if (!roomId) { redirectToLobby(); return; }

  document.getElementById('self-name').textContent = myName;
  try {
    const rawUser = sessionStorage.getItem('site_user');
    const info = rawUser ? JSON.parse(rawUser) : null;
    const username = info && info.username ? info.username : myName;
    if (username) {
      applyCardCounterAccess(getCardCounterEnabledFromSession());
      syncUserProfileFromServer(username).then((u) => {
        if (u) applyCardCounterAccess(u.vip === true);
        if (typeof preloadCardStyleAssets === 'function') preloadCardStyleAssets(getUserCardStyleMode());
      }).catch(() => {});
    }
  } catch (_) {}

  // 绑定得分悬浮提示
  ['bottom', 'top', 'left', 'right'].forEach(slot => {
    const el = document.getElementById('score-' + slot);
    if (!el) return;
    el.addEventListener('mouseenter', () => showScoreCardsForSlot(slot, el));
    el.addEventListener('mouseleave', hideScoreCardsOverlay);
  });

  if (typeof initSoundAndQuickChat === 'function') {
    initSoundAndQuickChat();
  }
  initHandPointerSelection();
  initSortModeControls();
  applyAnimSpeed(hlAnimSpeed);

  socket = new GameSocket(onMessage, onOpen, onClose);
  socket.connect();
});

// 记牌器逻辑已拆至 ./card-counter.js

function onOpen() {
  hideReconnectOverlay();
  const name = getPlayerName() || myName;
  socket.send('identify', {
    playerId: getPlayerId(),
    name,
    roomId
  });
  socket.send('setPage', { page: 'game' });
}

function onClose() {
  if (gameState.phase !== 'end') {
    showReconnectOverlay();
  }
}

function showReconnectOverlay() {
  const el = document.getElementById('reconnectOverlay');
  if (el) el.style.display = 'flex';
}

function hideReconnectOverlay() {
  const el = document.getElementById('reconnectOverlay');
  if (el) el.style.display = 'none';
}

// ===================== 消息处理 =====================
function onMessage(msg) {
  switch (msg.type) {
    case 'connected':
      break;

    case 'identified':
      if (isSpectateMode) {
        socket.send('spectateRoom', { roomId });
        break;
      }
      socket.send('joinRoom', {
        roomId,
        playerId: getPlayerId(),
        playerName: getPlayerName() || myName
      });
      break;

    case 'spectating':
      if (msg.gameState) {
        if (typeof window.mountSpectateBanner === 'function') {
          window.mountSpectateBanner('huolong', roomId, msg.gameState.spectatorCount || 1);
        }
        applySpectatorGameState(msg.gameState);
      }
      break;

    case 'spectatorCount':
      if (typeof window.updateSpectateCount === 'function') {
        window.updateSpectateCount(msg.count || 0, roomId);
      }
      break;

    case 'reconnected':
      if (msg.gameState) applyGameState(msg.gameState, msg.position, msg.playerIndex);
      break;

    case 'gameStarted':
      handleGameStarted(msg);
      break;

    case 'cardDealt':
      handleCardDealt(msg);
      break;

    case 'dealingDone':
      handleDealingDone();
      break;

    case 'canDeclare':
      showDeclareBtn(msg.bigJokerCount, msg.hasDeclarer, msg.isSelfDeclarer, msg.declarerJokerCount);
      break;

    case 'declareStarted':
      addMessage('系统', `${msg.playerName} 选择亮牌！等待下一张牌定主花色...`);
      showNotification(`${msg.playerName} 选择亮牌！`, 'info', 3000);
      playSoundFx('playDeclare');
      break;

    case 'counterDeclareStarted':
      addMessage('系统', `${msg.playerName} 用${msg.jokerCount}张大王发起反亮！等待下一张牌定花色...`);
      showNotification(`${msg.playerName} 发起反亮！`, 'info', 3000);
      playSoundFx('playDeclare');
      break;

    case 'jokerDeclared':
      handleJokerDeclared(msg);
      break;

    case 'autoTrumpSet':
      handleAutoTrump(msg);
      break;

    case 'declareFinal':
      handleDeclareFinal(msg);
      break;

    case 'startBurying':
      handleStartBurying(msg);
      break;

    case 'waitingBurying':
      handleWaitingBurying(msg);
      break;

    case 'buryingDone':
      handleBuryingDone(msg);
      break;

    case 'jokerClaimStart':
      handleJokerClaimStart(msg);
      break;

    case 'jokerClaimUpdate':
      handleJokerClaimUpdate(msg);
      break;

    case 'jokerClaimDone':
      handleJokerClaimDone(msg);
      break;

    case 'cardsPlayed':
      handleCardsPlayed(msg);
      break;
    case 'showBottomCards':
      showBottomPeek(msg);
      break;
    case 'hideBottomCards':
      hideBottomPeek();
      break;

    case 'nextTurn':
      hideVipHintBanner();
      setCurrentTurn(msg.currentTurn);
      break;

    case 'turnTimer':
      startPlayTurnCountdown(msg.currentTurn, msg.timeoutSec);
      break;

    case 'playHint':
      handlePlayHint(msg);
      break;

    case 'quickChat':
      if (typeof showQuickChatBubble === 'function') showQuickChatBubble(msg);
      break;

    case 'roundEnd':
      handleRoundEnd(msg);
      break;

    case 'newRound':
      handleNewRound(msg);
      break;

    case 'gameEnd':
      handleGameEnd(msg);
      break;

    case 'gameAborted':
      closeExitGameModal();
      hideExitVoteBar();
      setExitGameBtnVisible(false);
      showNotification(msg.message, 'error', 4000);
      setTimeout(() => returnToRoom(), 3000);
      break;

    case 'exitVoteStarted':
      handleExitVoteStarted(msg);
      break;

    case 'exitVoteUpdated':
      handleExitVoteUpdated(msg);
      break;

    case 'exitVoteEnded':
      handleExitVoteEnded(msg);
      break;

    case 'forceReturnLobby':
      showNotification(msg.message, 'error', 5000);
      setTimeout(() => returnToLobby(), 3000);
      break;

    case 'chat':
      addMessage(msg.playerName, msg.message);
      break;

    case 'playerReconnected':
      // 清除该玩家的断线倒计时
      if (disconnectCountdowns[msg.playerName]) {
        clearInterval(disconnectCountdowns[msg.playerName].timerId);
        delete disconnectCountdowns[msg.playerName];
      }
      addMessage('系统', `${msg.playerName} 重新连接`);
      showNotification(`${msg.playerName} 重新连接`, 'success', 2000);
      break;

    case 'playerDisconnected':
      addMessage('系统', `${msg.playerName} 已断开连接，等待重连（60秒）`);
      // 如果已有旧计时，先清除
      if (disconnectCountdowns[msg.playerName]) {
        clearInterval(disconnectCountdowns[msg.playerName].timerId);
      }
      (function startCountdown(name) {
        let remain = 60;
        const tick = () => {
          if (remain <= 0) {
            clearInterval(disconnectCountdowns[name].timerId);
            delete disconnectCountdowns[name];
            showNotification(`${name} 断线超时，座位将被释放或本局结束`, 'error', 4000);
            return;
          }
          showNotification(`${name} 已断开连接，等待重连（${remain}秒）`, 'error', 1200);
          remain--;
        };
        tick();
        const id = setInterval(tick, 1000);
        disconnectCountdowns[name] = { timerId: id };
      })(msg.playerName);
      break;

    case 'autoPlayToggle':
      handleAutoPlayToggle(msg);
      break;

    case 'forcedLogout':
      handleForcedLogoutGame(msg);
      break;

    case 'nameDuplicate':
      showNotification(msg.message, 'error', 5000);
      break;

    case 'error':
      if (playSubmitPending) {
        clearPlaySubmitPending();
        updatePlayButton();
      }
      burySubmitPending = false;
      showNotification(msg.message, 'error');
      break;
  }
}

function handleForcedLogoutGame(msg) {
  const reason = msg.reason || '账号已经在其他地方登录';
  showNotification(reason, 'error', 5000);
  try {
    const raw = sessionStorage.getItem('site_user');
    const info = raw ? JSON.parse(raw) : null;
    if (info && info.username) {
      const mapRaw = localStorage.getItem('hl_active_sessions');
      if (mapRaw) {
        const map = JSON.parse(mapRaw) || {};
        if (map[info.username]) {
          delete map[info.username];
          localStorage.setItem('hl_active_sessions', JSON.stringify(map));
        }
      }
    }
  } catch (_) {}
  try {
    sessionStorage.removeItem('site_user');
    sessionStorage.removeItem('hl_room_id');
    sessionStorage.removeItem('hl_position');
    sessionStorage.removeItem('hl_name');
  } catch (_) {}
  setTimeout(() => {
    location.href = '/login.html';
  }, 800);
}

// ===================== 游戏开始 =====================

function handleGameStarted(msg) {
  clearPlayTurnCountdown();
  resetHandDragState();
  if (gameEndRevealTimer) {
    clearTimeout(gameEndRevealTimer);
    gameEndRevealTimer = null;
  }
  hasShownDeclareFx = false;
  gameState.myIndex = msg.playerIndex;
  gameState.myHand = [];
  gameState.players = msg.players;
  gameState.phase = 'dealing';
  gameState.currentLevel = msg.currentLevel || '3';
  gameState.trumpSuit = msg.trumpSuit || null;
  gameState.idleScore = 0;
  gameState.selectedCardIds = new Set();
  gameState.playedCards = {};
  gameState.isFirstGame = msg.isFirstGame !== false;
  gameState.teamLevels = msg.teamLevels || { 0: '3', 1: '3' };
  gameState.scores = msg.scores || { 0: 0, 1: 0 };
  gameState.bankerIndex = msg.bankerIndex ?? -1;
  gameState.bottomHasBigJoker = false;
  gameState.peekBottomCards = null;
  gameState.bottomVisible = false;
  gameState.roundLeadCount = null;
  gameState.playerRoundScores = [0, 0, 0, 0];
  gameState.playerScoreCards = [[], [], [], []];

  const lrBtn0 = document.getElementById('lastRoundBtn');
  if (lrBtn0) lrBtn0.style.display = 'none';
  hideExitVoteBar();
  closeExitGameModal();
  setExitGameBtnVisible(true);
  updateGameSideButtons();

  updatePlayerNames(msg.players);
  updateBankerDisplay();
  renderHand();

  gameState.players.forEach((p, i) => {
    if (i === gameState.myIndex) return;
    updateOpponentCount(p.position, 0);
  });

  document.getElementById('levelInfo').textContent = `级牌：${gameState.currentLevel}`;
  updateTeamLevelDisplay();
  clearPlayedCards();
  setTurnIndicator('发牌中...');
  setScore(0);

  if (msg.trumpSuit) {
    renderTrumpInfo(msg.trumpSuit, msg.trumpSuitName);
  }
  if (msg.bankerIndex >= 0 && msg.bankerName) {
    const suitText = msg.trumpSuitName ? `，主花色：${msg.trumpSuitName}` : '';
    addMessage('系统', `本局庄家：${msg.bankerName}${suitText}`);
  }

  addMessage('系统', '游戏开始！正在发牌...');
}

function handleCardDealt(msg) {
  const { card, totalCards, isBigJoker } = msg;

  // 加入自己手牌
  gameState.myHand.push(card);

  // 增量渲染：直接插入排序位置
  renderHand();

  // 同步更新所有对手的牌数 (+1)
  gameState.players.forEach((p, i) => {
    if (i === gameState.myIndex) return;
    const slot = getRelativeSlot(p.position);
    const countEl = document.getElementById(`${slot}-count`);
    if (countEl) countEl.textContent = `${totalCards}张`;
    renderOpponentCards(slot, totalCards);
  });

  if (isBigJoker && gameState.isFirstGame) {
    showNotification('您收到大王！可以选择亮牌', 'success', 3000);
  }
}

function handleDealingDone() {
  if (gameState.isFirstGame) {
    if (gameState.phase === 'dealing') {
      gameState.phase = 'declaring';
    }
    setTurnIndicator('发牌完成，等待亮牌...');
    addMessage('系统', '发牌完成！等待亮牌定主');
  } else {
    setTurnIndicator('发牌完成，等待扣底...');
    addMessage('系统', '发牌完成');
  }
  renderHand({ animate: true });
}

function applySpectatorGameState(gs) {
  applyGameState({ ...gs, hand: [] }, 'bottom', -1);
  ['handCards', 'playBtn', 'hintBtn', 'sortModeWrap', 'autoPlayBtn', 'exitGameBtn', 'buryControlBar'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });
  const selfCount = document.getElementById('self-count');
  if (selfCount) selfCount.textContent = '观战只读';
  const selfName = document.getElementById('self-name');
  if (selfName && gs.players && gs.players[0]) selfName.textContent = gs.players[0].name;
  addMessage('系统', '已进入观战模式（只读，不可见玩家手牌）');
}

function applyGameState(gs, pos, playerIndex) {
  if (!gs) return;
  clearPlayTurnCountdown();
  clearPlaySubmitPending();
  burySubmitPending = false;
  // 断线重连后清掉上局残留的弹窗/浮层，避免旧结算面板盖在当前快照上
  const staleResultModal = document.getElementById('resultModal');
  if (staleResultModal) staleResultModal.style.display = 'none';
  if (typeof hideJokerClaimModal === 'function') hideJokerClaimModal();
  if (typeof hideDeclareModal === 'function') hideDeclareModal();
  if (typeof hideVipHintBanner === 'function') hideVipHintBanner();
  const staleLastRound = document.getElementById('lastRoundOverlay');
  if (staleLastRound) staleLastRound.remove();
  if (typeof hideBottomPeek === 'function') hideBottomPeek();
  const staleBanner = document.getElementById('autoPlayBanner');
  if (staleBanner && gs.phase !== 'end') staleBanner.remove();
  gameState.phase = gs.phase;
  gameState.bankerIndex = gs.bankerIndex;
  gameState.currentTurn = gs.currentTurn;
  gameState.trumpSuit = gs.trumpSuit;
  gameState.currentLevel = gs.currentLevel || '3';
  gameState.idleScore = gs.idleScore || 0;
  gameState.players = gs.players || [];
  gameState.myHand = gs.hand || [];
  gameState.selectedCardIds = new Set();
  gameState.playedCards = {};
  gameState.playerRoundScores = gs.playerRoundScores || [0, 0, 0, 0];
  gameState.playerScoreCards = gs.playerScoreCards || [[], [], [], []];
  if (gs.teamLevels) gameState.teamLevels = gs.teamLevels;
  if (gs.scores) gameState.scores = gs.scores;
  if (playerIndex !== undefined) gameState.myIndex = playerIndex;

  if (gs.phase === 'playing' || gs.phase === 'jokerClaim') {
    syncBottomCardsState(gs);
  } else {
    gameState.bottomHasBigJoker = false;
    gameState.peekBottomCards = null;
    gameState.bottomVisible = false;
  }

  updatePlayerNames(gs.players);
  updateBankerDisplay();
  updatePlayerScoresDisplay();
  renderHand();

  // 恢复对手牌数
  if (gs.handCounts && gs.players) {
    gs.players.forEach((p, i) => {
      if (i === gameState.myIndex) return;
      updateOpponentCount(p.position, gs.handCounts[i]);
    });
  }

  setScore(gameState.idleScore);
  if (gs.trumpSuit) renderTrumpInfo(gs.trumpSuit, gs.trumpSuitName);
  document.getElementById('levelInfo').textContent = `级牌：${gameState.currentLevel}`;
  updateTeamLevelDisplay();
  clearPlayedCards();

  // 恢复当前轮已打出的牌
  if (gs.roundPlays && gs.roundPlays.length > 0) {
    gameState.roundLeadCount = gs.roundPlays[0].cards.length;
    gs.roundPlays.forEach(rp => {
      const slot = getRelativeSlot(rp.position);
      showPlayedCards(slot, rp.cards, { animate: false });
      recordUsedCards(rp.cards);
    });
  } else {
    gameState.roundLeadCount = null;
  }

  if (gs.phase === 'dealing') {
    setTurnIndicator('发牌中...');
  } else if (gs.phase === 'declaring') {
    setTurnIndicator('发牌完成，等待亮牌定主...');
    if (gs.hasBigJoker) {
      const myBigJokers = gameState.myHand.filter(c => c.jokerType === 'big').length;
      if (myBigJokers >= 2 && gs.trumpSuit) {
        showCounterDeclareBtn();
        hideCounterDeclareBtn_timer();
      }
    }
  } else if (gs.phase === 'burying') {
    if (playerIndex === gs.bankerIndex) {
      burySelectedIds = new Set();
      showBuryControls(true);
      setTurnIndicator('请从手牌中选择6张底牌');
    } else {
      setTurnIndicator('庄家正在扣底牌...');
    }
  } else if (gs.phase === 'jokerClaim') {
    applyJokerClaimReconnectState(gs);
  } else if (gs.phase === 'playing') {
    setCurrentTurn(gs.currentTurn);
  }
  setExitGameBtnVisible(gs.phase !== 'end');
  if (gs.activeVote) {
    handleExitVoteStarted(gs.activeVote);
  } else {
    hideExitVoteBar();
  }

  addMessage('系统', '重连成功，游戏状态已恢复');
  showNotification('重连成功！', 'success', 2000);

  // 若记牌器已打开，刷新
  const overlay = document.getElementById('cardCounterOverlay');
  if (overlay && overlay.classList.contains('show')) renderCardCounter();

  updateGameSideButtons();
}

// ===================== 亮牌 =====================

// 兼容 public/game.html 中 modal 按钮（旧 UI 仍可能被触发）
// server.js 的 declareJoker/skipDeclare 逻辑不依赖 suit 参数，因此 suit 这里仅用于签名兼容
function declareJoker(_suit) {
  if (!socket) return;
  try {
    socket.send('declareJoker', {});
  } catch (_) {}
  hideDeclareModal();
  removeDeclareBtn();
}

function skipDeclare() {
  if (!socket) return;
  try {
    socket.send('skipDeclare');
  } catch (_) {}
  hideDeclareModal();
  removeDeclareBtn();
}

function hideDeclareModal() {
  const el = document.getElementById('declareModal');
  if (el) el.style.display = 'none';
}

function showCounterDeclareBtn() {
  // 断线重连后用于展示“反亮”按钮：只要我们已有>=2张大王，就允许发起反亮
  const myBigJokers = (gameState.myHand || []).filter(c => c && c.jokerType === 'big').length;
  if (myBigJokers < 2) return;

  // 直接复用现有“亮牌浮动按钮”UI：hasDeclarer=true 且 isSelfDeclarer=false -> 文案为“反亮”
  showDeclareBtn(myBigJokers, true, false, 0);
}

let _counterDeclareTimer = null;
function hideCounterDeclareBtn_timer() {
  // 不要求精确时序，只要避免长时间残留按钮即可
  try {
    if (_counterDeclareTimer) clearTimeout(_counterDeclareTimer);
  } catch (_) {}

  _counterDeclareTimer = setTimeout(() => {
    // 仍在亮主阶段则清理；进入扣底/出牌后按钮自然会被 removeDeclareBtn() 清掉
    if (gameState && gameState.phase === 'declaring') removeDeclareBtn();
  }, 25000);
}

function showDeclareBtn(bigJokerCount, hasDeclarer, isSelfDeclarer, declarerJokerCount) {
  removeDeclareBtn();

  if (hasDeclarer) {
    if (isSelfDeclarer) {
      if (bigJokerCount <= (declarerJokerCount || 0)) return;
    } else {
      if (bigJokerCount < 2) return;
    }
  }

  const nextCount = isSelfDeclarer ? (declarerJokerCount || 0) + 1 : 1;

  const btn = document.createElement('button');
  btn.id = 'declareBtnFloat';
  btn.className = 'btn-gold';
  // 手牌每张牌 renderHand 会设 z-index: 1000+，必须高于该值，否则按钮被牌面盖住（图片风格更明显）
  btn.style.cssText = 'position:fixed;bottom:140px;left:50%;transform:translateX(-50%);z-index:12000;font-size:16px;padding:10px 24px;animation:popIn 0.3s ease;';
  if (hasDeclarer && isSelfDeclarer) {
    btn.textContent = `再亮牌（第${nextCount}张大王）`;
  } else if (hasDeclarer && !isSelfDeclarer) {
    btn.textContent = `反亮（${bigJokerCount}张大王）`;
  } else {
    btn.textContent = `亮牌（第${nextCount}张大王）`;
  }
  btn.onclick = () => {
    socket.send('declareJoker', {});
    removeDeclareBtn();
  };
  document.body.appendChild(btn);
}

function removeDeclareBtn() {
  const btn = document.getElementById('declareBtnFloat');
  if (btn) btn.remove();
  const btn2 = document.getElementById('counterDeclareBtn');
  if (btn2) btn2.remove();
}

function handleJokerDeclared(msg) {
  const prevBanker = gameState.bankerIndex;
  const isCounter = !!msg.isCounter || (prevBanker >= 0 && prevBanker !== msg.playerIndex) || (msg.jokerCount >= 2 && prevBanker >= 0);
  gameState.trumpSuit = msg.suit;
  gameState.bankerIndex = msg.playerIndex;
  updateBankerDisplay();
  const suitName = msg.suitName || '';
  renderTrumpInfo(msg.suit);
  renderHand();
  removeDeclareBtn();
  // 主花色变化后，记牌器需要重新归类
  const overlay = document.getElementById('cardCounterOverlay');
  if (overlay && overlay.classList.contains('show')) renderCardCounter();

  const autoCardInfo = msg.autoCard ? `（定主牌：${SUIT_NAME[msg.autoCard.suit] || ''}${msg.autoCard.value}）` : '';
  const declareText = msg.jokerCount >= 2
    ? `${msg.playerName} 用${msg.jokerCount}张大王亮牌！主花色：${suitName}${autoCardInfo}`
    : `${msg.playerName} 亮牌！主花色：${suitName}${autoCardInfo}`;
  addMessage('系统', declareText);
  showNotification(declareText, 'info', 3000);
  playSoundFx('playDeclare');
  hasShownDeclareFx = true;
  if (typeof HuolongFX !== 'undefined' && HuolongFX) {
    HuolongFX.showDeclare({
      playerName: msg.playerName,
      suitName,
      jokerCount: msg.jokerCount,
      isCounter
    });
  }

  // 其他玩家可以反亮（需要2张大王）
  if (msg.canCounter && msg.playerIndex !== gameState.myIndex) {
    const myBigJokers = gameState.myHand.filter(c => c.jokerType === 'big').length;
    if (myBigJokers >= 2) {
      showDeclareBtn(myBigJokers, true, false, msg.jokerCount);
    }
  }
}

function handleDeclareFinal(msg) {
  gameState.trumpSuit = msg.trumpSuit;
  gameState.bankerIndex = msg.bankerIndex;
  updateBankerDisplay();
  renderTrumpInfo(msg.trumpSuit);
  renderHand();
  removeDeclareBtn();
  addMessage('系统', `亮牌确定！主花色：${msg.trumpSuitName}，${msg.bankerName} 担任庄家`);
  if (!hasShownDeclareFx && typeof HuolongFX !== 'undefined' && HuolongFX) {
    HuolongFX.showDeclare({
      playerName: msg.bankerName || '庄家',
      suitName: msg.trumpSuitName || '',
      jokerCount: 1,
      isCounter: false
    });
  }
  const overlay = document.getElementById('cardCounterOverlay');
  if (overlay && overlay.classList.contains('show')) renderCardCounter();
}

function handleAutoTrump(msg) {
  gameState.trumpSuit = msg.trumpSuit;
  gameState.bankerIndex = msg.bankerIndex;
  updateBankerDisplay();
  renderTrumpInfo(msg.trumpSuit);
  renderHand();
  hideDeclareModal();
  addMessage('系统', `无人亮牌，自动设定主花色：${msg.trumpSuitName}，${msg.bankerName} 担任庄家`);
  const overlay = document.getElementById('cardCounterOverlay');
  if (overlay && overlay.classList.contains('show')) renderCardCounter();
}

// ===================== 扣底牌 =====================

function handleStartBurying(msg) {
  gameState.phase = 'burying';
  gameState.myHand = msg.hand || gameState.myHand;
  burySelectedIds = new Set();
  burySubmitPending = false;

  renderHand();
  showBuryControls(true);
  setTurnIndicator('请从手牌中选择6张底牌');
  addMessage('系统', '您是庄家，请从手牌中选择6张底牌');
}

function handleWaitingBurying(msg) {
  gameState.phase = 'burying';
  setTurnIndicator(`${msg.bankerName} 正在扣底牌...`);
  addMessage('系统', `主花色：${msg.trumpSuitName}，${msg.bankerName} 扣底牌中...`);
}

function showBuryControls(show) {
  const buryBar = document.getElementById('buryControlBar');
  if (buryBar) buryBar.style.display = show ? 'flex' : 'none';
  const gameCtrl = document.querySelector('.game-controls');
  if (gameCtrl) gameCtrl.style.display = show ? 'none' : 'flex';
}

function toggleBuryCard(cardId, el) {
  if (burySelectedIds.has(cardId)) {
    burySelectedIds.delete(cardId);
    el.classList.remove('selected');
  } else {
    if (burySelectedIds.size >= 6) {
      showNotification('只能选择6张底牌', 'error');
      return;
    }
    burySelectedIds.add(cardId);
    el.classList.add('selected');
  }
  updateBuryCount();
}

function updateBuryCount() {
  const el = document.getElementById('buryCountDisplay');
  const btn = document.getElementById('buryConfirmBtn');
  const n = burySelectedIds.size;
  if (el) el.textContent = `已选 ${n}/6 张`;
  if (btn) btn.disabled = (n !== 6);
}

function confirmBury() {
  if (burySubmitPending) return;
  if (burySelectedIds.size !== 6) {
    showNotification('请选择恰好6张底牌', 'error');
    return;
  }
  const ids = Array.from(burySelectedIds);
  if (new Set(ids).size !== 6) {
    showNotification('选择的底牌存在重复，请重新选择', 'error');
    return;
  }
  // 确保这 6 张牌仍在当前手牌中（防止渲染/选择异常）
  const handIds = new Set((gameState.myHand || []).map(c => c && c.id).filter(Boolean));
  const missing = ids.filter(id => !handIds.has(id));
  if (missing.length > 0) {
    showNotification('选择的底牌不在手牌中，请重新选择', 'error');
    return;
  }
  burySubmitPending = true;
  socket.send('buryCards', { cardIds: ids });
  showBuryControls(false);
}

// ===================== 扣王 =====================

let jokerClaimBigCount = 0;
let jokerClaimSubmitted = false;

function hideJokerClaimModal() {
  const el = document.getElementById('jokerClaimModal');
  if (el) el.style.display = 'none';
}

function showJokerClaimModal(bigCount) {
  jokerClaimBigCount = bigCount || 0;
  const modal = document.getElementById('jokerClaimModal');
  const stepYesNo = document.getElementById('jokerClaimStepYesNo');
  const stepCount = document.getElementById('jokerClaimStepCount');
  const desc = document.getElementById('jokerClaimDesc');
  if (!modal) return;

  if (jokerClaimBigCount <= 0) {
    if (desc) desc.textContent = '您手中没有大王，无法扣王。';
    if (stepYesNo) stepYesNo.style.display = 'none';
    if (stepCount) stepCount.style.display = 'none';
    modal.style.display = 'flex';
    submitJokerClaimChoice(0);
    return;
  }

  if (desc) desc.textContent = `您有 ${jokerClaimBigCount} 张大王，是否从底牌补牌？`;
  if (stepYesNo) stepYesNo.style.display = 'flex';
  if (stepCount) stepCount.style.display = 'none';
  modal.style.display = 'flex';
}

function showJokerClaimCountStep() {
  const stepYesNo = document.getElementById('jokerClaimStepYesNo');
  const stepCount = document.getElementById('jokerClaimStepCount');
  const hint = document.getElementById('jokerClaimCountHint');
  const btns = document.getElementById('jokerClaimCountBtns');
  if (stepYesNo) stepYesNo.style.display = 'none';
  if (stepCount) stepCount.style.display = 'block';
  if (hint) hint.textContent = `请选择要从底牌补回的张数（1～${jokerClaimBigCount}）；对应大王将放入底牌`;
  if (btns) {
    btns.innerHTML = '';
    for (let n = 1; n <= jokerClaimBigCount; n++) {
      const b = document.createElement('button');
      b.className = 'btn-gold';
      b.type = 'button';
      b.textContent = `扣 ${n} 张`;
      b.onclick = () => submitJokerClaimChoice(n);
      btns.appendChild(b);
    }
  }
}

function onJokerClaimYesNo(yes) {
  if (jokerClaimSubmitted) return;
  if (!yes) {
    submitJokerClaimChoice(0);
    return;
  }
  showJokerClaimCountStep();
}

function onJokerClaimSkip() {
  if (jokerClaimSubmitted) return;
  submitJokerClaimChoice(0);
}

function submitJokerClaimChoice(count) {
  if (jokerClaimSubmitted) return;
  jokerClaimSubmitted = true;
  hideJokerClaimModal();
  if (socket) socket.send('jokerClaimChoice', { count });
  const label = count > 0 ? `已选择扣 ${count} 张` : '已选择不扣王';
  addMessage('系统', label);
  setJokerClaimWaitingIndicator();
}

function setJokerClaimWaitingIndicator(pendingCount) {
  const pending = pendingCount != null ? pendingCount : null;
  const isBanker = gameState.myIndex === gameState.bankerIndex;
  if (isBanker) {
    setTurnIndicator('等待其他玩家扣王…');
  } else if (jokerClaimSubmitted) {
    setTurnIndicator(pending > 0 ? `等待其他玩家扣王（剩余 ${pending} 人）…` : '等待其他玩家扣王…');
  } else {
    setTurnIndicator('请选择是否扣王');
  }
}

function handleJokerClaimStart(msg) {
  showBuryControls(false);
  hideBottomPeek();
  jokerClaimSubmitted = false;

  gameState.phase = 'jokerClaim';
  gameState.myHand = msg.hand || gameState.myHand;
  gameState.trumpSuit = msg.trumpSuit;
  gameState.currentLevel = msg.currentLevel || gameState.currentLevel;
  gameState.bankerIndex = msg.bankerIndex;
  if (msg.playerRoundScores) gameState.playerRoundScores = msg.playerRoundScores;
  if (msg.playerScoreCards) gameState.playerScoreCards = msg.playerScoreCards;

  renderHand();
  syncHandCountsFromMsg(msg);
  setScore(0);
  updatePlayerScoresDisplay();

  syncBottomCardsState(msg);
  gameState.roundLeadCount = null;
  updateGameSideButtons();

  if (gameState.myIndex === gameState.bankerIndex) {
    addMessage('系统', '扣底完成，等待其他玩家扣王');
  } else {
    addMessage('系统', `${msg.bankerName} 扣底完成，请选择是否扣王`);
  }
  setJokerClaimWaitingIndicator(msg.pendingCount);

  const isBanker = gameState.myIndex === gameState.bankerIndex;
  if (isBanker) {
    jokerClaimSubmitted = true;
    hideJokerClaimModal();
  } else if (msg.bigJokerCount > 0) {
    showJokerClaimModal(msg.bigJokerCount);
  } else {
    showJokerClaimModal(0);
  }
}

function handleJokerClaimUpdate(msg) {
  const names = (msg.decided || []).map(d => d.playerName).filter(Boolean);
  if (names.length) {
    addMessage('系统', `已完成扣王选择：${names.join('、')}`);
  }
  setJokerClaimWaitingIndicator(msg.pendingCount);
}

function applyJokerClaimReconnectState(gs) {
  jokerClaimSubmitted = gs.myJokerClaimChoice !== null && gs.myJokerClaimChoice !== undefined;
  syncBottomCardsState(gs);
  updateGameSideButtons();
  setJokerClaimWaitingIndicator(gs.jokerClaimPending);

  const isBanker = gameState.myIndex === gameState.bankerIndex;
  if (isBanker || jokerClaimSubmitted) {
    hideJokerClaimModal();
  } else if (gs.bigJokerCount > 0) {
    showJokerClaimModal(gs.bigJokerCount);
  } else if (!jokerClaimSubmitted) {
    showJokerClaimModal(0);
  }
}

function handleJokerClaimDone(msg) {
  hideJokerClaimModal();
  jokerClaimSubmitted = true;

  let anyClaimed = false;
  const claimSummaries = [];
  if (msg.results && msg.results.length) {
    msg.results.forEach(r => {
      if (r.taken > 0) {
        anyClaimed = true;
        const jk = r.jokersToBottom > 0 ? `，${r.jokersToBottom} 张大王入底` : '';
        addMessage('系统', `${r.playerName} 扣王补回 ${r.taken} 张牌${jk}`);
        claimSummaries.push(`${r.playerName} 换 ${r.taken} 张`);
      }
    });
  }
  if (anyClaimed) {
    playSoundFx('playDeclare');
    if (typeof HuolongFX !== 'undefined' && HuolongFX) {
      HuolongFX.showJokerClaim({ summary: claimSummaries.join(' · ') });
    }
  }

  applyPlayingStart(msg);
  addMessage('系统', '扣王结束，游戏开始！');
}

function syncHandCountsFromMsg(msg) {
  if (msg.handCounts && gameState.players && gameState.players.length === msg.handCounts.length) {
    gameState.players.forEach((p, i) => {
      if (i !== gameState.myIndex) {
        updateOpponentCount(p.position, msg.handCounts[i]);
      }
    });
  } else {
    updateHandCounts();
  }
}

function applyPlayingStart(msg) {
  gameState.phase = 'playing';
  burySubmitPending = false;
  clearPlaySubmitPending();
  gameState.myHand = msg.hand || gameState.myHand;
  gameState.trumpSuit = msg.trumpSuit;
  gameState.currentLevel = msg.currentLevel || gameState.currentLevel;
  if (msg.playerRoundScores) gameState.playerRoundScores = msg.playerRoundScores;
  if (msg.playerScoreCards) gameState.playerScoreCards = msg.playerScoreCards;

  renderHand();
  syncHandCountsFromMsg(msg);
  setScore(0);
  updatePlayerScoresDisplay();

  if (msg.trumpSuit) renderTrumpInfo(msg.trumpSuit);
  document.getElementById('levelInfo').textContent = `级牌：${gameState.currentLevel}`;

  setCurrentTurn(msg.currentTurn);

  syncBottomCardsState(msg);
  gameState.roundLeadCount = null;
  updateGameSideButtons();
}

// ===================== 出牌阶段 =====================

function handleBuryingDone(msg) {
  applyPlayingStart(msg);
  addMessage('系统', `${msg.bankerName || '庄家'} 扣底完成，游戏开始！`);
}

// 底牌与记牌器侧边栏弹窗逻辑已拆至 ./card-counter.js 与 ./game-panels.js

// ===================== 手牌渲染 =====================

function clearPlaySubmitPending() {
  playSubmitPending = false;
  if (playSubmitTimer) {
    clearTimeout(playSubmitTimer);
    playSubmitTimer = null;
  }
}

function playSelectedCards() {
  if (playSubmitPending) return;
  if (gameState.selectedCardIds.size === 0) {
    showNotification('请先选择要出的牌', 'error');
    return;
  }
  if (gameState.currentTurn !== gameState.myIndex) {
    showNotification('还没到您的回合', 'error');
    return;
  }
  if (gameState.roundLeadCount == null) {
    const selectedCards = (gameState.myHand || []).filter(c => c && gameState.selectedCardIds.has(c.id));
    const leadError = selectedCards.length !== gameState.selectedCardIds.size
      ? LEAD_PATTERN_ERROR
      : validateLeadSelection(selectedCards);
    if (leadError) {
      showNotification(leadError, 'error');
      return;
    }
  }

  playSubmitPending = true;
  if (playSubmitTimer) clearTimeout(playSubmitTimer);
  playSubmitTimer = setTimeout(() => {
    playSubmitTimer = null;
    playSubmitPending = false;
    updatePlayButton();
  }, 1500);
  const btn = document.getElementById('playBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '出牌中...';
  }

  hideVipHintBanner();
  socket.send('playCards', { cardIds: Array.from(gameState.selectedCardIds) });
  gameState.selectedCardIds = new Set();
  updatePlayButton();
}

// ===================== 接收出牌通知 =====================

function handleCardsPlayed(msg) {
  clearPlayTurnCountdown();
  if (playSubmitPending) {
    clearPlaySubmitPending();
    updatePlayButton();
  }
  const { playerIndex, position, cards, handCount, roundCount } = msg;
  const slot = getRelativeSlot(position);

  playSoundFx('playCard');

  if (roundCount === 1 && cards && cards.length > 0) {
    gameState.roundLeadCount = cards.length;
  }

  // 从手牌移除（如果是自己）
  if (playerIndex === gameState.myIndex) {
    cards.forEach(c => {
      const idx = gameState.myHand.findIndex(h => h.id === c.id);
      if (idx !== -1) gameState.myHand.splice(idx, 1);
    });
    renderHand();
  }

  // 更新对手手牌数量
  updateOpponentCount(position, handCount);

  // 显示出牌
  showPlayedCards(slot, cards);
  // 记牌器记录已出现的牌
  recordUsedCards(cards);
  const overlay = document.getElementById('cardCounterOverlay');
  if (overlay && overlay.classList.contains('show')) renderCardCounter();
}

function toggleAutoPlay() {
  socket.send('autoPlay');
}

function handleAutoPlayToggle(msg) {
  isAutoPlay = msg.enabled;
  if (isAutoPlay) clearPlayTurnCountdown();
  const btn = document.getElementById('autoPlayBtn');
  if (btn) {
    btn.classList.toggle('active', isAutoPlay);
    btn.textContent = isAutoPlay ? '取消托管' : '托管';
  }

  let banner = document.getElementById('autoPlayBanner');
  if (isAutoPlay) {
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'autoPlayBanner';
      banner.className = 'auto-play-banner';
      banner.textContent = '托管中';
      document.body.appendChild(banner);
    }
    showNotification('已开启托管，将自动出牌', 'info');
  } else {
    if (banner) banner.remove();
    showNotification('已取消托管', 'info');
  }
}

// ===================== 导航 =====================

function returnToRoom() {
  socket.close();
  authFetch('/api/roomAccess', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ game: 'huolong', roomId, target: 'room' })
  })
    .then(r => r.json().catch(() => ({})))
    .then(data => {
      if (data && data.ok === true && data.token) {
        location.href = `room.html?roomId=${roomId}&t=${encodeURIComponent(data.token)}`;
      } else {
        location.href = '/login.html';
      }
    })
    .catch(() => { location.href = '/login.html'; });
}

// ===================== 投降 / 协商散局 / 强制逃跑 =====================
let exitVoteCountdownTimer = null;
let exitVoteState = null;
let forceEscapeArmed = false;
let forceEscapeArmTimer = null;

function setExitGameBtnVisible(visible) {
  const btn = document.getElementById('exitGameBtn');
  if (btn) btn.style.display = visible ? '' : 'none';
}

function resetForceEscapeConfirm() {
  forceEscapeArmed = false;
  if (forceEscapeArmTimer) {
    clearTimeout(forceEscapeArmTimer);
    forceEscapeArmTimer = null;
  }
  const btn = document.getElementById('forceEscapeBtn');
  const title = document.getElementById('forceEscapeTitle');
  if (btn) btn.classList.remove('armed');
  if (title) title.textContent = '🚪 强制逃跑';
}

function openExitGameModal() {
  if (gameState.phase === 'end') return;
  resetForceEscapeConfirm();
  const hasOtherHumans = (gameState.players || []).some((p, idx) => idx !== gameState.myIndex && p && !p.isBot);
  const desc = document.getElementById('forceEscapeDesc');
  if (desc) {
    desc.textContent = hasOtherHumans
      ? '立即强退并中止对局！同桌有真人玩家，您将 -300 分，其余真人各 +100 分。'
      : '立即退出当前人机对局（同桌无其他真人，不扣分）。';
  }
  const modal = document.getElementById('exitGameModal');
  if (modal) modal.style.display = 'flex';
}

function closeExitGameModal() {
  resetForceEscapeConfirm();
  const modal = document.getElementById('exitGameModal');
  if (modal) modal.style.display = 'none';
}

function submitExitVote(mode) {
  if (!socket) return;
  closeExitGameModal();
  socket.send('requestExitVote', { mode });
}

function confirmForceEscape() {
  if (!socket) return;
  if (!forceEscapeArmed) {
    forceEscapeArmed = true;
    const btn = document.getElementById('forceEscapeBtn');
    const title = document.getElementById('forceEscapeTitle');
    if (btn) btn.classList.add('armed');
    if (title) title.textContent = '⚠️ 再次点击确认强制逃跑';
    if (forceEscapeArmTimer) clearTimeout(forceEscapeArmTimer);
    forceEscapeArmTimer = setTimeout(() => resetForceEscapeConfirm(), 4000);
    return;
  }
  closeExitGameModal();
  socket.send('forceEscape', {});
}

function hideExitVoteBar() {
  exitVoteState = null;
  if (exitVoteCountdownTimer) {
    clearInterval(exitVoteCountdownTimer);
    exitVoteCountdownTimer = null;
  }
  const bar = document.getElementById('exitVoteBar');
  if (bar) {
    bar.style.display = 'none';
    bar.innerHTML = '';
  }
}

function handleExitVoteStarted(msg) {
  exitVoteState = {
    mode: msg.mode,
    initiatorName: msg.initiatorName,
    requiredVoters: msg.requiredVoters || [],
    agreedCount: msg.agreedCount || 0,
    agreedList: msg.agreedList || [],
    totalRequired: msg.totalRequired || 1,
    expiresAt: msg.expiresAt || (Date.now() + 20000)
  };
  renderExitVoteBar();
  if (exitVoteCountdownTimer) clearInterval(exitVoteCountdownTimer);
  exitVoteCountdownTimer = setInterval(() => {
    if (!exitVoteState) {
      clearInterval(exitVoteCountdownTimer);
      exitVoteCountdownTimer = null;
      return;
    }
    renderExitVoteBar();
  }, 1000);
}

function handleExitVoteUpdated(msg) {
  if (!exitVoteState) return;
  exitVoteState.agreedCount = msg.agreedCount || 0;
  exitVoteState.agreedList = msg.agreedList || [];
  renderExitVoteBar();
}

function handleExitVoteEnded(msg) {
  hideExitVoteBar();
  if (msg && msg.message) {
    showNotification(msg.message, msg.passed ? 'success' : 'info', 2500);
    addMessage('系统', msg.message);
  }
}

function respondExitVote(agree) {
  if (!socket) return;
  socket.send('respondExitVote', { agree: !!agree });
}

function returnToLobby() {
  sessionStorage.removeItem('hl_room_id');
  sessionStorage.removeItem('hl_position');
  socket.close();
  redirectToLobby();
}

// ===================== 对局桌面快捷键 (Enter/Space 出牌与扣底, H 提示, Esc 取消选牌) =====================
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) {
    return;
  }

  if (e.key === 'Escape') {
    const gsOverlay = document.getElementById('gameSettingsOverlay');
    if (gsOverlay && gsOverlay.classList.contains('show')) {
      closeGameSettingsPanel();
      return;
    }
    const sortMenu = document.getElementById('sortModeMenu');
    if (sortMenu && sortMenu.classList.contains('show')) {
      closeSortModeMenu();
      return;
    }
    const ccOverlay = document.getElementById('cardCounterOverlay');
    if (ccOverlay && ccOverlay.classList.contains('show')) {
      if (typeof toggleCardCounter === 'function') toggleCardCounter(false);
      return;
    }
    const lrOverlay = document.getElementById('lastRoundOverlay');
    if (lrOverlay && lrOverlay.classList.contains('show')) {
      lrOverlay.classList.remove('show');
      return;
    }
    if (gameState.phase === 'playing' && gameState.selectedCardIds.size > 0) {
      gameState.selectedCardIds.clear();
      renderHand();
      updatePlayButton();
    } else if (gameState.phase === 'burying' && burySelectedIds.size > 0) {
      burySelectedIds.clear();
      renderHand();
      updateBuryCount();
    }
    return;
  }

  if (e.key === 'h' || e.key === 'H') {
    if (gameState.phase === 'playing' && gameState.currentTurn === gameState.myIndex) {
      e.preventDefault();
      requestPlayHint();
    }
    return;
  }

  if (e.key === 'Enter' || e.key === ' ') {
    if (gameState.phase === 'burying' && gameState.myIndex === gameState.bankerIndex && burySelectedIds.size === 6) {
      e.preventDefault();
      confirmBury();
    } else if (gameState.phase === 'playing' && gameState.currentTurn === gameState.myIndex && gameState.selectedCardIds.size > 0) {
      e.preventDefault();
      playSelectedCards();
    }
  }
});
