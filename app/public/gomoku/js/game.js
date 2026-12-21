const params = new URLSearchParams(location.search);
const roomId = parseInt(params.get('roomId')) || parseInt(sessionStorage.getItem('gk_room_id'));
const myName = getGkPlayerName();
const BOARD_SIZE = 15;
const CELL = 32;
const LOGICAL_SIZE = CELL * (BOARD_SIZE + 1);
const COORD_LABELS = 'ABCDEFGHIJKLMNO';

let socket;
let gameState = null;
let myColor = null;
let canvas, ctx;
let roomJoined = false;
const disconnectCountdowns = {};
let rematchChoice = null;
let gameEnded = false;
let undoPending = false;
let aiHintPosition = null;
let hasVip = false;
let lastRoomPlayers = null;
let turnTimerInterval = null;
let turnTimerLastTickSec = -1;
let drawOfferPending = false;
let drawOfferBarTimer = null;
let hoverCell = null;
let boardPrefs = null;
let boardPanels = null;
let previewMove = null;

function getBoardPrefs() {
  if (typeof BoardVisuals === 'undefined' || !BoardVisuals) {
    return { theme: 'kaya', showCoords: false, showHover: true, pieceStyle: 'wood' };
  }
  return BoardVisuals.getPrefs('gomoku');
}

function currentBoardTheme() {
  const prefs = boardPrefs || getBoardPrefs();
  if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.getTheme === 'function') {
    return BoardVisuals.getTheme(prefs.theme);
  }
  return { id: 'kaya', from: '#e6c882', to: '#d8b263', line: '#3e2f1c', coord: '#5a452a', wood: true, grain: 0.045, grainColor: '#7a5a2c' };
}

window.addEventListener('DOMContentLoaded', () => {
  sessionStorage.removeItem('gk_navigating_to_game');
  applyGkTheme();
  canvas = document.getElementById('board');
  ctx = canvas.getContext('2d');
  boardPrefs = getBoardPrefs();
  if (typeof BoardVisuals !== 'undefined' && BoardVisuals) {
    BoardVisuals.setupHiDpiCanvas(canvas, ctx, LOGICAL_SIZE, LOGICAL_SIZE);
  } else {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(LOGICAL_SIZE * dpr);
    canvas.height = Math.round(LOGICAL_SIZE * dpr);
    canvas.style.width = LOGICAL_SIZE + 'px';
    canvas.style.height = LOGICAL_SIZE + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  canvas.addEventListener('click', onBoardClick);
  initBoardPanels();
  canvas.addEventListener('mousemove', onBoardMouseMove);
  canvas.addEventListener('mouseleave', onBoardMouseLeave);
  if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.mountSettingsControl === 'function') {
    const styleHost = document.getElementById('boardStyleHost');
    if (styleHost) {
      BoardVisuals.mountSettingsControl(styleHost, {
        game: 'gomoku',
        onChange: () => {
          boardPrefs = getBoardPrefs();
          drawBoard();
        }
      });
    }
  }
  drawGrid();

  document.getElementById('backBtn').addEventListener('click', () => {
    if (gameState && !gameState.winner && !gameEnded) {
      if (!confirm('当前对局正在进行中，直接退出将判逃跑扣分，确定离开吗？')) return;
    }
    clearTurnTimer();
    hideDrawOfferBar();
    socket.send('leaveRoom');
    gkGoHome();
  });

  document.getElementById('undoBtn').addEventListener('click', requestUndo);
  document.getElementById('drawBtn').addEventListener('click', requestOfferDraw);
  document.getElementById('drawAcceptBtn').addEventListener('click', () => respondOfferDraw(true));
  document.getElementById('drawRejectBtn').addEventListener('click', () => respondOfferDraw(false));
  document.getElementById('resignBtn').addEventListener('click', () => {
    if (!gameState || gameState.winner) return;
    if (confirm('确定要认输吗？')) socket.send('resign');
  });
  document.getElementById('undoAcceptBtn').addEventListener('click', () => respondUndo(true));
  document.getElementById('undoRejectBtn').addEventListener('click', () => respondUndo(false));

  document.getElementById('exitRoomBtn').addEventListener('click', () => {
    clearTurnTimer();
    hideDrawOfferBar();
    hideGameEndOverlay();
    socket.send('leaveRoom');
    gkGoHome();
  });
  document.getElementById('rematchBlackBtn').addEventListener('click', () => requestRematch('black'));
  document.getElementById('rematchWhiteBtn').addEventListener('click', () => requestRematch('white'));

  document.getElementById('aiHintBtn').addEventListener('click', requestAiHint);
  if (typeof SoundFX !== 'undefined' && SoundFX) {
    SoundFX.bindToggleButton('soundToggleBtn');
  }

  hasVip = refreshBoardVipAccess((vip) => {
    hasVip = vip;
    updateStatus();
  });

  socket = new GomokuSocket(onMessage, onOpen, onClose);
  socket.connect();
});

function onOpen() {
  hideReconnectOverlay();
  socket.send('identify', { playerId: getGkPlayerId(), name: myName, roomId });
  socket.send('setPage', { page: 'game' });
}

function onClose() {
  const overlay = document.getElementById('gameEndOverlay');
  const gameEndedVisible = overlay && overlay.classList.contains('show');
  if (!gameEndedVisible && !gameEnded) {
    showReconnectOverlay();
  }
}

function hideReconnectOverlay() {
  const el = document.getElementById('reconnectOverlay');
  if (el) el.style.display = 'none';
}

function showReconnectOverlay() {
  const el = document.getElementById('reconnectOverlay');
  if (el) el.style.display = 'flex';
}

function onMessage(msg) {
  switch (msg.type) {
    case 'identified':
      if (typeof window.isSpectatePage === 'function' && window.isSpectatePage()) {
        socket.send('spectateRoom', { roomId });
        break;
      }
      socket.send('joinRoom', { roomId, playerId: getGkPlayerId(), playerName: myName });
      break;
    case 'spectating':
      hideReconnectOverlay();
      if (typeof window.mountSpectateBanner === 'function') {
        window.mountSpectateBanner('gomoku', roomId, (msg.gameState && msg.gameState.spectatorCount) || 1);
      }
      if (msg.gameState) applyState(msg.gameState, msg.roomInfo);
      document.querySelectorAll('.game-controls, .board-controls, .game-actions').forEach(el => { el.style.display = 'none'; });
      break;
    case 'spectatorCount':
      if (typeof window.updateSpectateCount === 'function') window.updateSpectateCount(msg.count || 0, roomId);
      if (boardPanels) boardPanels.setSpectatorCount(msg.count || 0);
      break;
    case 'joinedRoom':
    case 'reconnected':
      roomJoined = true;
      hideReconnectOverlay();
      if (msg.gameState) {
        applyState(msg.gameState, msg.roomInfo);
        hideGameEndOverlay();
      } else if (msg.finishedState) {
        applyState(msg.finishedState.gameState, msg.roomInfo);
        showGameEndOverlay(msg.finishedState.winner, msg.finishedState.winnerColor, msg.finishedState.reason, msg.finishedState.matchId);
      } else if (!gameState) {
        drawGrid();
      }
      break;
    case 'gameStarted':
      roomJoined = true;
      drawOfferPending = false;
      hideDrawOfferBar();
      hideGameEndOverlay();
      applyState(msg.gameState, msg.roomInfo);
      if (typeof SoundFX !== 'undefined' && SoundFX && gameState && !gameState.winner && myColor && gameState.currentColor === myColor) {
        SoundFX.playTurn();
      }
      break;
    case 'stonePlaced':
    case 'gameEnd':
    case 'undoDone':
      undoPending = false;
      drawOfferPending = false;
      hideUndoOverlay();
      hideDrawOfferBar();
      if (msg.type === 'gameEnd') clearTurnTimer();
      applyState(msg.gameState);
      if (msg.type === 'stonePlaced' && typeof SoundFX !== 'undefined' && SoundFX) {
        SoundFX.playMove();
        if (gameState && !gameState.winner && myColor && gameState.currentColor === myColor) {
          setTimeout(() => { try { SoundFX.playTurn(); } catch (_) {} }, 120);
        }
      }
      if (msg.type === 'gameEnd') {
        showGameEndOverlay(msg.winner, msg.winnerColor, msg.reason, msg.matchId);
      } else if (msg.type === 'undoDone') {
        const n = msg.undoCount || 1;
        gkShowNotification(`${msg.requesterName || '对方'} 悔棋成功，已收回 ${n} 子`, 'success', 2500);
      }
      break;
    case 'turnTimer':
      syncTurnTimer(msg.turnDeadlineAt, msg.turnTimeoutSec);
      break;
    case 'drawOfferSent':
      drawOfferPending = true;
      updateDrawButton();
      gkShowNotification(`已向对方发起求和（本局剩余 ${msg.remainChances ?? 0} 次机会）`, 'info', 3000);
      break;
    case 'drawOffered':
      showDrawOfferBar(msg.fromName, msg.expiresAt, msg.timeoutSec);
      break;
    case 'drawDeclined':
      drawOfferPending = false;
      hideDrawOfferBar();
      updateDrawButton();
      gkShowNotification(msg.message || '对方拒绝了求和请求', 'info', 2600);
      break;
    case 'undoPending':
      undoPending = true;
      gkShowNotification(msg.message || '已发送悔棋请求，等待对方回应…', 'info', 3000);
      updateUndoButton();
      break;
    case 'undoRequest':
      showUndoRequest(msg.requesterName, msg.undoCount);
      break;
    case 'undoRejected':
      undoPending = false;
      updateUndoButton();
      gkShowNotification(msg.message || '对方拒绝了你的悔棋请求', 'error', 3000);
      break;
    case 'rematchPending':
      updateRematchStatus(msg.playerName, msg.position);
      break;
    case 'rematchAck':
      rematchChoice = msg.position;
      highlightRematchChoice(msg.position);
      document.getElementById('rematchStatus').textContent = msg.waiting
        ? `已选择执${msg.position === 'black' ? '黑' : '白'}，等待对手…`
        : `已选择执${msg.position === 'black' ? '黑' : '白'}，正在开始…`;
      break;
    case 'gameAborted':
      clearTurnTimer();
      hideDrawOfferBar();
      gkShowNotification(msg.message, 'error', 4000);
      setTimeout(() => gkGoHome(), 3000);
      break;
    case 'forceReturnLobby':
      clearTurnTimer();
      hideDrawOfferBar();
      gkShowNotification(msg.message, 'error', 5000);
      setTimeout(() => {
        sessionStorage.removeItem('gk_room_id');
        socket.close();
        gkGoHome();
      }, 3000);
      break;
    case 'playerReconnected':
      if (disconnectCountdowns[msg.playerName]) {
        clearInterval(disconnectCountdowns[msg.playerName].timerId);
        delete disconnectCountdowns[msg.playerName];
      }
      gkShowNotification(`${msg.playerName} 重新连接`, 'success', 2000);
      break;
    case 'playerDisconnected':
      if (disconnectCountdowns[msg.playerName]) {
        clearInterval(disconnectCountdowns[msg.playerName].timerId);
      }
      (function startCountdown(name) {
        let remain = 60;
        const tick = () => {
          if (remain <= 0) {
            clearInterval(disconnectCountdowns[name].timerId);
            delete disconnectCountdowns[name];
            gkShowNotification(`${name} 断线超时，本局将结束`, 'error', 4000);
            return;
          }
          gkShowNotification(`${name} 已断开连接，等待重连（${remain}秒）`, 'error', 1200);
          remain--;
        };
        tick();
        const id = setInterval(tick, 1000);
        disconnectCountdowns[name] = { timerId: id };
      })(msg.playerName);
      break;
    case 'chat':
      if (boardPanels) boardPanels.appendChat(msg);
      break;
    case 'chatError':
      (typeof showNotification === 'function' ? showNotification(msg.message || '发言失败', 'error') : (typeof window.showNotification === 'function' ? window.showNotification(msg.message || '发言失败', 'error') : null));
      break;
    case 'forcedLogout':
      gkShowNotification(msg.reason || '已退出登录', 'error', 4000);
      gkClearAuth();
      sessionStorage.removeItem('gk_room_id');
      try { socket.close(); } catch (_) {}
      setTimeout(() => { location.href = '/login.html'; }, 500);
      break;
    case 'playerLeft':
      if (gameEnded) {
        document.getElementById('rematchStatus').textContent = '对手已离开房间';
      }
      break;
    case 'error':
      drawOfferPending = false;
      updateDrawButton();
      gkShowNotification(msg.message, 'error');
      break;
    case 'aiHint':
      handleAiHint(msg);
      break;
  }
  syncChatHistoryFromMsg(msg);
}

function initBoardPanels() {
  if (typeof window.BoardPanels === 'undefined' || !window.BoardPanels) return;
  boardPanels = window.BoardPanels.mount({
    game: 'gomoku',
    leftEl: document.getElementById('boardLeftPanel'),
    rightEl: document.getElementById('boardRightPanel'),
    mobileBarEl: document.getElementById('boardMobileBar'),
    drawerBtnHostEl: document.getElementById('boardDrawerHost'),
    onSendChat: function (text) {
      try { socket && socket.send('chat', { message: text }); } catch (_) {}
    },
    onPreviewMove: function (move, idx) {
      previewMove = move || null;
      try { drawBoard(); } catch (_) {}
    }
  });
  refreshBoardPanels();
}

function isSpectatingNow() {
  return !!(typeof window.isSpectatePage === 'function' && window.isSpectatePage());
}

function clearPlayerHintEval() {
  if (!isSpectatingNow() && !hasBotInGame() && boardPanels && typeof boardPanels.updateEval === 'function') {
    boardPanels.updateEval(null, false);
  }
}

function refreshBoardPanels() {
  if (!boardPanels) return;
  var mySide = null;
  if (myColor !== null && myColor !== undefined && !isSpectatingNow()) mySide = myColor;
  boardPanels.updateState(gameState, {
    mySide: mySide,
    isSpectator: isSpectatingNow(),
    spectatorCount: (gameState && gameState.spectatorCount != null) ? gameState.spectatorCount : undefined
  });
}

function syncChatHistoryFromMsg(msg) {
  if (boardPanels && msg && Array.isArray(msg.chatHistory)) boardPanels.setChatHistory(msg.chatHistory);
}

function drawPreviewOverlay() {
  if (!previewMove) return;
  var theme = currentBoardTheme();
  var color = theme && theme.id === 'ink' ? 'rgba(240, 243, 246, 0.9)' : 'rgba(37, 99, 235, 0.85)';
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.setLineDash([6, 5]);
  if (previewMove.row != null && previewMove.col != null) {
    var x = CELL + previewMove.col * CELL;
    var y = CELL + previewMove.row * CELL;
    ctx.beginPath(); ctx.arc(x, y, CELL * 0.5, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();
}


function showGameEndOverlay(winner, winnerColor, reason, matchId) {
  const overlay = document.getElementById('gameEndOverlay');
  const text = document.getElementById('gameEndWinner');
  if (!overlay || !text) return;
  gameEnded = true;
  rematchChoice = null;
  highlightRematchChoice(null);
  document.getElementById('rematchStatus').textContent = '';
  if (reason === 'draw_agreed') {
    text.textContent = '双方协议和棋！';
  } else if (reason === 'timeout' && winner) {
    const colorLabel = winnerColor === 1 ? '黑棋' : '白棋';
    text.textContent = `${winner}（${colorLabel}）获胜（对方超时判负）！`;
  } else if (winner) {
    const colorLabel = winnerColor === 1 ? '黑棋' : '白棋';
    text.textContent = `${winner}（${colorLabel}）获胜！`;
  } else if (winnerColor === 0) {
    text.textContent = '对局结束 - 和棋';
  } else {
    text.textContent = '对局结束';
  }

  let replayBtn = document.getElementById('gameEndReplayBtn');
  if (matchId) {
    if (!replayBtn) {
      replayBtn = document.createElement('button');
      replayBtn.id = 'gameEndReplayBtn';
      replayBtn.className = 'btn-replay-end';
      replayBtn.type = 'button';
      replayBtn.textContent = '📼 复盘本局';
      const exitBtn = document.getElementById('exitRoomBtn');
      if (exitBtn && exitBtn.parentNode) {
        exitBtn.parentNode.insertBefore(replayBtn, exitBtn);
      }
    }
    replayBtn.classList.remove('hidden');
    replayBtn.onclick = () => { location.href = `/replay.html?id=${encodeURIComponent(matchId)}`; };
  } else if (replayBtn) {
    replayBtn.classList.add('hidden');
  }

  overlay.classList.add('show');
}

function hasBotInGame() {
  const list = (gameState && Array.isArray(gameState.players) && gameState.players.length)
    ? gameState.players
    : (Array.isArray(lastRoomPlayers) ? lastRoomPlayers : []);
  return list.some(p => p && p.isBot);
}

function clearTurnTimer() {
  if (turnTimerInterval) {
    clearInterval(turnTimerInterval);
    turnTimerInterval = null;
  }
  turnTimerLastTickSec = -1;
  const badge = document.getElementById('turnTimerBadge');
  if (badge) {
    badge.classList.add('hidden');
    badge.classList.remove('urgent');
  }
}

function syncTurnTimer(turnDeadlineAt, turnTimeoutSec) {
  clearTurnTimer();
  const deadline = Number(turnDeadlineAt);
  const timeoutSec = Number(turnTimeoutSec);
  if (gameState && !gameState.winner && !gameEnded) {
    const nextTimeout = Number.isFinite(timeoutSec) && timeoutSec > 0 ? timeoutSec : 0;
    const nextDeadline = Number.isFinite(deadline) && deadline > 0 ? deadline : null;
    if (gameState.turnTimeoutSec !== nextTimeout || gameState.turnDeadlineAt !== nextDeadline) {
      gameState.turnTimeoutSec = nextTimeout;
      gameState.turnDeadlineAt = nextDeadline;
      refreshBoardPanels();
    }
  }
  if (!gameState || gameState.winner || gameEnded || hasBotInGame() || !Number.isFinite(deadline) || deadline <= 0 || !Number.isFinite(timeoutSec) || timeoutSec <= 0) {
    return;
  }
  const badge = document.getElementById('turnTimerBadge');
  if (!badge) return;
  badge.classList.remove('hidden');

  const tick = () => {
    if (!gameState || gameState.winner || gameEnded || hasBotInGame()) {
      clearTurnTimer();
      return;
    }
    const remain = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    badge.textContent = `⏱ ${remain}s`;
    badge.classList.toggle('urgent', remain <= 10);
    const isMyTurn = !!(myColor && gameState.currentColor === myColor);
    if (isMyTurn && remain >= 1 && remain <= 5 && remain !== turnTimerLastTickSec) {
      turnTimerLastTickSec = remain;
      if (typeof SoundFX !== 'undefined' && SoundFX && typeof SoundFX.playTick === 'function') {
        SoundFX.playTick();
      }
    }
    if (remain <= 0 && turnTimerInterval) {
      clearInterval(turnTimerInterval);
      turnTimerInterval = null;
    }
  };
  tick();
  turnTimerInterval = setInterval(tick, 250);
}

function updateDrawButton() {
  const btn = document.getElementById('drawBtn');
  if (!btn) return;
  const canShow = !!(gameState && !gameState.winner && !gameEnded && !hasBotInGame());
  btn.classList.toggle('hidden', !canShow);
  btn.disabled = !canShow || drawOfferPending;
}

function requestOfferDraw() {
  if (!gameState || gameState.winner || gameEnded || hasBotInGame() || drawOfferPending) return;
  drawOfferPending = true;
  updateDrawButton();
  const ok = socket.send('offerDraw');
  if (!ok) {
    drawOfferPending = false;
    updateDrawButton();
    gkShowNotification('连接已断开，请刷新页面后重试', 'error');
  }
}

function hideDrawOfferBar() {
  if (drawOfferBarTimer) {
    clearInterval(drawOfferBarTimer);
    drawOfferBarTimer = null;
  }
  const bar = document.getElementById('drawOfferBar');
  if (bar) bar.classList.add('hidden');
}

function showDrawOfferBar(fromName, expiresAt, timeoutSec) {
  hideDrawOfferBar();
  const bar = document.getElementById('drawOfferBar');
  const textEl = document.getElementById('drawOfferText');
  if (!bar || !textEl) return;

  const esc = typeof escapeHtml === 'function' ? escapeHtml : (s => String(s || ''));
  const safeName = esc(fromName || '对手');
  const deadline = Number(expiresAt) > 0 ? Number(expiresAt) : (Date.now() + (Number(timeoutSec) || 15) * 1000);

  const render = () => {
    const remain = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    textEl.innerHTML = `🤝 <b>${safeName}</b> 请求和棋（${remain}s）`;
    if (remain <= 0) hideDrawOfferBar();
  };
  render();
  bar.classList.remove('hidden');
  drawOfferBarTimer = setInterval(render, 500);
}

function respondOfferDraw(accept) {
  hideDrawOfferBar();
  socket.send('respondDraw', { accept: !!accept });
}

function hideGameEndOverlay() {
  const overlay = document.getElementById('gameEndOverlay');
  if (overlay) overlay.classList.remove('show');
  gameEnded = false;
  undoPending = false;
  rematchChoice = null;
  highlightRematchChoice(null);
  const status = document.getElementById('rematchStatus');
  if (status) status.textContent = '';
  updateUndoButton();
}

function showUndoRequest(requesterName, undoCount) {
  const overlay = document.getElementById('undoOverlay');
  const text = document.getElementById('undoRequestText');
  if (!overlay || !text) return;
  const n = undoCount || 1;
  const detail = n === 1 ? '收回自己上一手棋' : '收回双方各上一手棋';
  text.textContent = `${requesterName || '对手'} 请求悔棋（${detail}），是否同意？`;
  overlay.classList.add('show');
}

function hideUndoOverlay() {
  const overlay = document.getElementById('undoOverlay');
  if (overlay) overlay.classList.remove('show');
}

function requestUndo() {
  if (!gameState || gameState.winner || gameEnded) {
    gkShowNotification('对局已结束，无法悔棋', 'error');
    return;
  }
  if (undoPending) {
    gkShowNotification('已有悔棋请求等待回应', 'error');
    return;
  }
  const ok = socket.send('requestUndo');
  if (!ok) gkShowNotification('连接已断开，请刷新页面后重试', 'error');
}

function respondUndo(accept) {
  hideUndoOverlay();
  const ok = socket.send('respondUndo', { accept });
  if (!ok) gkShowNotification('连接已断开，请刷新页面后重试', 'error');
}

function updateUndoButton() {
  const btn = document.getElementById('undoBtn');
  if (!btn) return;
  const canUndo = gameState && !gameState.winner && !gameEnded && !undoPending;
  btn.disabled = !canUndo;
}

function highlightRematchChoice(position) {
  const blackBtn = document.getElementById('rematchBlackBtn');
  const whiteBtn = document.getElementById('rematchWhiteBtn');
  if (!blackBtn || !whiteBtn) return;
  blackBtn.classList.toggle('selected', position === 'black');
  whiteBtn.classList.toggle('selected', position === 'white');
}

function updateRematchStatus(playerName, position) {
  const status = document.getElementById('rematchStatus');
  if (!status) return;
  const colorLabel = position === 'black' ? '黑' : '白';
  if (playerName === myName) {
    status.textContent = `已选择执${colorLabel}，等待对手…`;
    highlightRematchChoice(position);
    rematchChoice = position;
  } else {
    status.textContent = `${playerName} 选择了执${colorLabel}，请选择另一色开始`;
  }
}

function requestRematch(position) {
  if (!gameEnded) return;
  highlightRematchChoice(position);
  rematchChoice = position;
  const ok = socket.send('rematch', { position });
  if (!ok) {
    gkShowNotification('连接已断开，请刷新页面后重试', 'error');
    return;
  }
  document.getElementById('rematchStatus').textContent =
    `已选择执${position === 'black' ? '黑' : '白'}，正在开始…`;
}

function applyState(state, roomInfo) {
  gameState = state;
  aiHintPosition = null; // 清除 AI 提示
  if (roomInfo && roomInfo.players) {
    lastRoomPlayers = roomInfo.players;
    const me = roomInfo.players.find(p => p.name === myName);
    if (me) myColor = me.position === 'black' ? 1 : 2;
  }
  if (!myColor && state.players) {
    const me = state.players.find(p => p.name === myName);
    if (me) myColor = me.position === 'black' ? 1 : 2;
  }
  drawBoard();
  updateStatus();
  updateUndoButton();
  updateDrawButton();
  if (state && !state.winner && !gameEnded && state.turnDeadlineAt && state.turnTimeoutSec) {
    syncTurnTimer(state.turnDeadlineAt, state.turnTimeoutSec);
  } else if (!state || state.winner || gameEnded || hasBotInGame()) {
    clearTurnTimer();
  }
  refreshBoardPanels();
  if (isSpectatingNow() && boardPanels && typeof boardPanels.updateEval === 'function') {
    const evalInfo = state && state.lastEval;
    boardPanels.updateEval(evalInfo ? evalInfo.firstSideWinrate : null, true);
  }
}

function updateStatus() {
  if (!gameState) return;
  const el = document.getElementById('statusBar');
  const aiBtn = document.getElementById('aiHintBtn');
  
  if (gameState.winner) {
    el.textContent = '对局已结束';
    if (aiBtn) aiBtn.classList.add('hidden');
    return;
  }
  
  const turnName = gameState.players && gameState.players[gameState.currentTurnIndex];
  const turnText = turnName
    ? `当前：${turnName.name}（${gameState.currentColor === 1 ? '黑' : '白'}）`
    : `当前：${gameState.currentColor === 1 ? '黑棋' : '白棋'}行棋`;
  el.textContent = turnText;
  
  // 仅 VIP 且轮到自己行棋时显示 AI 提示按钮
  if (aiBtn) {
    const isMyTurn = gameState.currentColor === myColor;
    aiBtn.classList.toggle('hidden', !(hasVip && isMyTurn));
  }
}

function drawGrid() {
  const theme = currentBoardTheme();
  const prefs = boardPrefs || getBoardPrefs();
  if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.drawBoardBackground === 'function') {
    BoardVisuals.drawBoardBackground(ctx, LOGICAL_SIZE, LOGICAL_SIZE, theme);
  } else {
    const grad = ctx.createLinearGradient(0, 0, LOGICAL_SIZE, LOGICAL_SIZE);
    grad.addColorStop(0, theme.from);
    grad.addColorStop(1, theme.to);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, LOGICAL_SIZE, LOGICAL_SIZE);
  }
  ctx.strokeStyle = theme.line;
  ctx.lineWidth = 1;
  for (let i = 0; i < BOARD_SIZE; i++) {
    const p = CELL + i * CELL;
    ctx.beginPath(); ctx.moveTo(CELL, p); ctx.lineTo(CELL + (BOARD_SIZE - 1) * CELL, p); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(p, CELL); ctx.lineTo(p, CELL + (BOARD_SIZE - 1) * CELL); ctx.stroke();
  }
  ctx.lineWidth = 1.6;
  ctx.strokeRect(CELL, CELL, (BOARD_SIZE - 1) * CELL, (BOARD_SIZE - 1) * CELL);
  ctx.lineWidth = 1;
  const stars = [[3, 3], [3, 11], [7, 7], [11, 3], [11, 11]];
  ctx.fillStyle = theme.line;
  for (const [r, c] of stars) {
    ctx.beginPath();
    ctx.arc(CELL + c * CELL, CELL + r * CELL, 3, 0, Math.PI * 2);
    ctx.fill();
  }
  if (prefs.showCoords) {
    ctx.fillStyle = theme.coord;
    ctx.font = '10px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < BOARD_SIZE; i++) {
      const p = CELL + i * CELL;
      ctx.fillText(COORD_LABELS[i], p, CELL * 0.48);
      ctx.fillText(COORD_LABELS[i], p, LOGICAL_SIZE - CELL * 0.48);
      const num = String(BOARD_SIZE - i);
      ctx.fillText(num, CELL * 0.48, p);
      ctx.fillText(num, LOGICAL_SIZE - CELL * 0.48, p);
    }
  }
}

function drawBoard() {
  if (!gameState || !gameState.board) {
    drawGrid();
    return;
  }
  drawGrid();
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const v = gameState.board[r][c];
      if (!v) continue;
      drawStone(r, c, v);
    }
  }
  drawGhostStone();
  if (gameState.lastMove) {
    const { row, col } = gameState.lastMove;
    const x = CELL + col * CELL;
    const y = CELL + row * CELL;
    ctx.strokeStyle = currentBoardTheme().id === 'ink' ? '#e6edf3' : '#c62828';
    ctx.lineWidth = 2;
    ctx.strokeRect(x - 8, y - 8, 16, 16);
  }
  
  // 绘制 AI 提示
  if (aiHintPosition && !gameState.winner) {
    const { row, col } = aiHintPosition;
    if (gameState.board && gameState.board[row] && gameState.board[row][col] === 0) {
      drawAiHint(row, col);
    } else {
      aiHintPosition = null;
    }
  }
  drawPreviewOverlay();
}

function drawStone(row, col, color, alpha) {
  const x = CELL + col * CELL;
  const y = CELL + row * CELL;
  const radius = CELL * 0.4;
  ctx.save();
  if (alpha !== undefined) ctx.globalAlpha = alpha;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
  ctx.beginPath();
  ctx.arc(x + 1.5, y + 2.5, radius + 0.5, 0, Math.PI * 2);
  ctx.fill();
  const grad = ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.4, radius * 0.1, x, y, radius);
  if (color === 1) {
    grad.addColorStop(0, '#5c6066');
    grad.addColorStop(0.55, '#23262b');
    grad.addColorStop(1, '#0a0b0d');
  } else {
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.6, '#f1f1ee');
    grad.addColorStop(1, '#cfcfca');
  }
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = color === 1 ? 'rgba(0, 0, 0, 0.55)' : 'rgba(70, 62, 50, 0.38)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function drawGhostStone() {
  const prefs = boardPrefs || getBoardPrefs();
  if (!prefs.showHover || !gameState || gameState.winner || gameEnded) return;
  if (!myColor || gameState.currentColor !== myColor || !hoverCell) return;
  if (!gameState.board || !gameState.board[hoverCell.row]) return;
  if (gameState.board[hoverCell.row][hoverCell.col] !== 0) return;
  drawStone(hoverCell.row, hoverCell.col, myColor, 0.35);
}

function eventToCell(e) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const x = (e.clientX - rect.left) * (LOGICAL_SIZE / rect.width);
  const y = (e.clientY - rect.top) * (LOGICAL_SIZE / rect.height);
  const col = Math.round((x - CELL) / CELL);
  const row = Math.round((y - CELL) / CELL);
  if (row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) return null;
  return { row, col };
}

function onBoardMouseMove(e) {
  const prefs = boardPrefs || getBoardPrefs();
  if (!prefs.showHover) return;
  const cell = eventToCell(e);
  const prev = hoverCell;
  if (cell ? (prev && prev.row === cell.row && prev.col === cell.col) : !prev) return;
  hoverCell = cell;
  drawBoard();
}

function onBoardMouseLeave() {
  if (!hoverCell) return;
  hoverCell = null;
  drawBoard();
}

function onBoardClick(e) {
  if (!gameState || gameState.winner) return;
  const cell = eventToCell(e);
  if (!cell) return;
  const clearHover = !!(hoverCell && hoverCell.row === cell.row && hoverCell.col === cell.col);
  clearPlayerHintEval();
  socket.send('placeStone', { row: cell.row, col: cell.col });
  if (clearHover) {
    hoverCell = null;
    setTimeout(drawBoard, 0);
  }
}

function requestAiHint() {
  if (!gameState || gameState.winner) {
    gkShowNotification('对局未进行中', 'error');
    return;
  }
  
  if (myColor !== gameState.currentColor) {
    gkShowNotification('还没轮到你', 'error');
    return;
  }
  
  const aiBtn = document.getElementById('aiHintBtn');
  if (aiBtn) {
    aiBtn.disabled = true;
    aiBtn.textContent = '计算中...';
  }
  
  socket.send('requestAiHint', {});
  
  setTimeout(() => {
    if (aiBtn) {
      aiBtn.disabled = false;
      aiBtn.textContent = 'AI 提示';
    }
  }, 5000);
}

function handleAiHint(msg) {
  const aiBtn = document.getElementById('aiHintBtn');
  if (aiBtn) {
    aiBtn.disabled = false;
    aiBtn.textContent = 'AI 提示';
  }
  if (boardPanels && typeof boardPanels.updateEval === 'function') {
    boardPanels.updateEval(msg.evalWinrate, true);
  }
  
  if (!msg.row && msg.row !== 0 || !msg.col && msg.col !== 0) {
    gkShowNotification('AI 暂无推荐落子', 'error');
    return;
  }
  
  aiHintPosition = { row: msg.row, col: msg.col };
  
  let message = `AI 推荐: ${String.fromCharCode(65 + msg.col)}${msg.row + 1}`;
  if (msg.winRate !== null && msg.winRate !== undefined) {
    message += ` (胜率: ${(msg.winRate * 100).toFixed(1)}%)`;
  }
  if (msg.source === 'rapfi') {
    message += ' [Rapfi]';
  } else if (msg.source === 'builtin') {
    message += ' [内置AI]';
  }
  if (typeof msg.evalWinrate === 'number' && Number.isFinite(msg.evalWinrate)) {
    message += ' · AI 评估：黑 ' + Math.round(Math.max(0, Math.min(100, msg.evalWinrate))) + '%';
  }
  
  gkShowNotification(message, 'success', 8000);
  drawBoard();
}

function drawAiHint(row, col) {
  const x = CELL + col * CELL;
  const y = CELL + row * CELL;
  
  ctx.save();
  ctx.strokeStyle = '#00ff00';
  ctx.lineWidth = 3;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.arc(x, y, CELL * 0.45, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
  
  ctx.fillStyle = 'rgba(0, 255, 0, 0.3)';
  ctx.beginPath();
  ctx.arc(x, y, CELL * 0.35, 0, Math.PI * 2);
  ctx.fill();
}

