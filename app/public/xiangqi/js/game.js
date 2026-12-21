/**
 * 象棋游戏主逻辑
 */

const BOARD_ROWS = 10;
const BOARD_COLS = 9;
const CELL_SIZE = 50;
const LOGICAL_W = CELL_SIZE * (BOARD_COLS + 1);
const LOGICAL_H = CELL_SIZE * (BOARD_ROWS + 1);
const CN_NUMS_BOTTOM = ['九', '八', '七', '六', '五', '四', '三', '二', '一'];

const params = new URLSearchParams(window.location.search);
const roomId = parseInt(params.get('roomId')) || parseInt(sessionStorage.getItem('xq_room_id'));

let socket;
let gameState = null;
let myColor = null;
let canvas, ctx;
let selectedPiece = null;
let lastMove = null;
let hintMove = null;  // AI 提示的着法
let hasVip = false;
let roomJoined = false;
const disconnectCountdowns = {};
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
  return BoardVisuals.getPrefs('xiangqi');
}

function currentBoardTheme() {
  const prefs = boardPrefs || getBoardPrefs();
  if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.getTheme === 'function') {
    return BoardVisuals.getTheme(prefs.theme);
  }
  return { id: 'kaya', from: '#e6c882', to: '#d8b263', line: '#3e2f1c', coord: '#5a452a', wood: true, grain: 0.045, grainColor: '#7a5a2c' };
}

window.addEventListener('DOMContentLoaded', () => {
  if (!roomId) {
    console.error('[象棋] 没有 roomId，重定向到大厅');
    location.href = '/xiangqi/index.html';
    return;
  }
  
  sessionStorage.removeItem('xq_navigating_to_game');
  applyXqTheme();
  canvas = document.getElementById('board');
  ctx = canvas.getContext('2d');
  boardPrefs = getBoardPrefs();
  if (typeof BoardVisuals !== 'undefined' && BoardVisuals) {
    BoardVisuals.setupHiDpiCanvas(canvas, ctx, LOGICAL_W, LOGICAL_H);
  } else {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(LOGICAL_W * dpr);
    canvas.height = Math.round(LOGICAL_H * dpr);
    canvas.style.width = LOGICAL_W + 'px';
    canvas.style.height = LOGICAL_H + 'px';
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
        game: 'xiangqi',
        onChange: () => {
          boardPrefs = getBoardPrefs();
          drawBoard();
        }
      });
    }
  }

  drawBoard();

  document.getElementById('backBtn').addEventListener('click', () => {
    const overlay = document.getElementById('gameEndOverlay');
    const gameEndedVisible = overlay && overlay.classList.contains('show');
    if (gameState && !gameState.winner && !gameEndedVisible) {
      if (!confirm('当前对局正在进行中，直接退出将判逃跑扣分，确定离开吗？')) return;
    }
    clearTurnTimer();
    hideDrawOfferBar();
    socket.send('leaveRoom');
    xqGoHome();
  });

  document.getElementById('hintBtn').addEventListener('click', () => {
    if (!hasVip) return;
    if (gameState && gameState.currentColor === myColor) {
      socket.send('requestHint');
      xqShowNotification('正在请求 AI 提示...', 'info', 2000);
    } else {
      xqShowNotification('不是你的回合', 'warning', 2000);
    }
  });

  hasVip = refreshBoardVipAccess((vip) => {
    hasVip = vip;
    updateStatus();
  });

  document.getElementById('drawBtn').addEventListener('click', requestOfferDraw);
  document.getElementById('drawAcceptBtn').addEventListener('click', () => respondOfferDraw(true));
  document.getElementById('drawRejectBtn').addEventListener('click', () => respondOfferDraw(false));

  document.getElementById('resignBtn').addEventListener('click', () => {
    if (confirm('确定要认输吗？')) {
      socket.send('resign');
    }
  });

  document.getElementById('rematchBtn').addEventListener('click', () => {
    socket.send('rematch');
  });

  document.getElementById('exitRoomBtn').addEventListener('click', () => {
    clearTurnTimer();
    hideDrawOfferBar();
    socket.close();
    xqGoHome();
  });

  if (typeof SoundFX !== 'undefined' && SoundFX) {
    SoundFX.bindToggleButton('soundToggleBtn');
  }

  socket = new XiangqiSocket(onMessage, onOpen, onClose);
  socket.connect();
});

function onOpen() {
  hideReconnectOverlay();
  socket.send('identify', { playerId: getXqPlayerId(), name: getXqPlayerName(), roomId });
  socket.send('setPage', { page: 'game' });
}

function onClose() {
  const overlay = document.getElementById('gameEndOverlay');
  const gameEndedVisible = overlay && overlay.classList.contains('show');
  if (!gameEndedVisible && !gameState?.winner) {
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
      socket.send('joinRoom', { roomId, playerId: getXqPlayerId(), playerName: getXqPlayerName() });
      break;
    case 'spectating':
      hideReconnectOverlay();
      if (typeof window.mountSpectateBanner === 'function') {
        window.mountSpectateBanner('xiangqi', roomId, (msg.gameState && msg.gameState.spectatorCount) || 1);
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
        drawBoard();
      }
      break;
    case 'rematchWaiting':
      xqShowNotification(msg.message || '等待对手确认再来一局...', 'info', 3000);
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
    case 'moveMade':
      drawOfferPending = false;
      hideDrawOfferBar();
      applyState(msg.gameState);
      if (typeof SoundFX !== 'undefined' && SoundFX) {
        SoundFX.playMove();
        if (gameState && !gameState.winner && myColor && gameState.currentColor === myColor) {
          setTimeout(() => { try { SoundFX.playTurn(); } catch (_) {} }, 120);
        }
      }
      if (msg.type === 'gameEnd') {
        showGameEndOverlay(msg.winner, msg.winnerColor, msg.reason, msg.matchId);
      }
      break;
    case 'turnTimer':
      syncTurnTimer(msg.turnDeadlineAt, msg.turnTimeoutSec);
      break;
    case 'drawOfferSent':
      drawOfferPending = true;
      updateDrawButton();
      xqShowNotification(`已向对方发起求和（本局剩余 ${msg.remainChances ?? 0} 次机会）`, 'info', 3000);
      break;
    case 'drawOffered':
      showDrawOfferBar(msg.fromName, msg.expiresAt, msg.timeoutSec);
      break;
    case 'drawDeclined':
      drawOfferPending = false;
      hideDrawOfferBar();
      updateDrawButton();
      xqShowNotification(msg.message || '对方拒绝了求和请求', 'info', 2600);
      break;
    case 'gameEnd':
      drawOfferPending = false;
      clearTurnTimer();
      hideDrawOfferBar();
      applyState(msg.gameState);
      showGameEndOverlay(msg.winner, msg.winnerColor, msg.reason, msg.matchId);
      break;
    case 'gameAborted':
      clearTurnTimer();
      hideDrawOfferBar();
      xqShowNotification(msg.message, 'error', 4000);
      setTimeout(() => xqGoHome(), 3000);
      break;
    case 'forceReturnLobby':
      clearTurnTimer();
      hideDrawOfferBar();
      xqShowNotification(msg.message, 'error', 5000);
      setTimeout(() => {
        sessionStorage.removeItem('xq_room_id');
        socket.close();
        xqGoHome();
      }, 3000);
      break;
    case 'playerReconnected':
      if (disconnectCountdowns[msg.playerName]) {
        clearInterval(disconnectCountdowns[msg.playerName].timerId);
        delete disconnectCountdowns[msg.playerName];
      }
      xqShowNotification(`${msg.playerName} 重新连接`, 'success', 2000);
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
            xqShowNotification(`${name} 断线超时，本局将结束`, 'error', 4000);
            return;
          }
          xqShowNotification(`${name} 已断开连接，等待重连（${remain}秒）`, 'error', 1200);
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
      xqShowNotification(msg.reason || '已退出登录', 'error', 4000);
      xqClearAuth();
      sessionStorage.removeItem('xq_room_id');
      try { socket.close(); } catch (_) {}
      setTimeout(() => { location.href = '/login.html'; }, 500);
      break;
    case 'hint':
      if (boardPanels && typeof boardPanels.updateEval === 'function') {
        boardPanels.updateEval(msg.evalWinrate, true);
      }
      const evalText = (typeof msg.evalWinrate === 'number' && Number.isFinite(msg.evalWinrate))
        ? ' · AI 评估：红 ' + Math.round(Math.max(0, Math.min(100, msg.evalWinrate))) + '%'
        : '';
      if (msg.move) {
        const { from, to } = msg.move;
        highlightHint(from, to);
        xqShowNotification('AI 已在棋盘标记建议着法' + evalText, 'success', 3000);
      } else {
        xqShowNotification('AI 未找到合适的着法' + evalText, 'warning', 2000);
      }
      break;
    case 'error':
      drawOfferPending = false;
      updateDrawButton();
      xqShowNotification(msg.message, 'error');
      break;
  }
  syncChatHistoryFromMsg(msg);
}

function initBoardPanels() {
  if (typeof window.BoardPanels === 'undefined' || !window.BoardPanels) return;
  boardPanels = window.BoardPanels.mount({
    game: 'xiangqi',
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
  if (previewMove.fromRow != null && previewMove.toRow != null) {
    var fx = CELL_SIZE + previewMove.fromCol * CELL_SIZE;
    var fy = CELL_SIZE + previewMove.fromRow * CELL_SIZE;
    var tx = CELL_SIZE + previewMove.toCol * CELL_SIZE;
    var ty = CELL_SIZE + previewMove.toRow * CELL_SIZE;
    ctx.beginPath(); ctx.arc(fx, fy, CELL_SIZE * 0.3, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeRect(tx - 13, ty - 13, 26, 26);
    ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(tx, ty); ctx.stroke();
    var ang = Math.atan2(ty - fy, tx - fx);
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(tx - 14 * Math.cos(ang - 0.45), ty - 14 * Math.sin(ang - 0.45));
    ctx.moveTo(tx, ty);
    ctx.lineTo(tx - 14 * Math.cos(ang + 0.45), ty - 14 * Math.sin(ang + 0.45));
    ctx.stroke();
  } else if (previewMove.row != null && previewMove.col != null && !previewMove.pass) {
    var x = CELL_SIZE + previewMove.col * CELL_SIZE;
    var y = CELL_SIZE + previewMove.row * CELL_SIZE;
    ctx.beginPath(); ctx.arc(x, y, CELL_SIZE * 0.5, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();
}


function showGameEndOverlay(winner, winnerColor, reason, matchId) {
  const overlay = document.getElementById('gameEndOverlay');
  const text = document.getElementById('gameEndWinner');
  if (!overlay || !text) return;

  if (reason === 'draw_agreed') {
    text.textContent = '双方协议和棋！';
  } else if (reason === 'timeout' && winner) {
    const colorLabel = winnerColor === 1 ? '红方' : '黑方';
    text.textContent = `${winner}（${colorLabel}）获胜（对方超时判负）！`;
  } else if (winner) {
    const colorLabel = winnerColor === 1 ? '红方' : '黑方';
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
      replayBtn.type = 'button';
      replayBtn.textContent = '📼 复盘本局';
      const rematchBtn = document.getElementById('rematchBtn');
      if (rematchBtn && rematchBtn.parentNode) {
        rematchBtn.parentNode.insertBefore(replayBtn, rematchBtn);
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
  if (gameState && !gameState.winner) {
    const nextTimeout = Number.isFinite(timeoutSec) && timeoutSec > 0 ? timeoutSec : 0;
    const nextDeadline = Number.isFinite(deadline) && deadline > 0 ? deadline : null;
    if (gameState.turnTimeoutSec !== nextTimeout || gameState.turnDeadlineAt !== nextDeadline) {
      gameState.turnTimeoutSec = nextTimeout;
      gameState.turnDeadlineAt = nextDeadline;
      refreshBoardPanels();
    }
  }
  if (!gameState || gameState.winner || hasBotInGame() || !Number.isFinite(deadline) || deadline <= 0 || !Number.isFinite(timeoutSec) || timeoutSec <= 0) {
    return;
  }
  const badge = document.getElementById('turnTimerBadge');
  if (!badge) return;
  badge.classList.remove('hidden');

  const tick = () => {
    if (!gameState || gameState.winner || hasBotInGame()) {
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
  const canShow = !!(gameState && !gameState.winner && !hasBotInGame());
  btn.classList.toggle('hidden', !canShow);
  btn.disabled = !canShow || drawOfferPending;
}

function requestOfferDraw() {
  if (!gameState || gameState.winner || hasBotInGame() || drawOfferPending) return;
  drawOfferPending = true;
  updateDrawButton();
  const ok = socket.send('offerDraw');
  if (!ok) {
    drawOfferPending = false;
    updateDrawButton();
    xqShowNotification('连接已断开，请刷新页面后重试', 'error');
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
}

function applyState(state, roomInfo) {
  gameState = state;
  if (roomInfo && roomInfo.players) {
    lastRoomPlayers = roomInfo.players;
    const me = roomInfo.players.find(p => p.name === getXqPlayerName());
    if (me) myColor = me.position === 'red' ? 1 : 2;
  }
  if (!myColor && state.players) {
    const me = state.players.find(p => p.name === getXqPlayerName());
    if (me) myColor = me.position === 'red' ? 1 : 2;
  }
  drawBoard();
  updateStatus();
  updateDrawButton();
  if (state && !state.winner && state.turnDeadlineAt && state.turnTimeoutSec) {
    syncTurnTimer(state.turnDeadlineAt, state.turnTimeoutSec);
  } else if (!state || state.winner || hasBotInGame()) {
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
  const hintBtn = document.getElementById('hintBtn');
  if (gameState.winner) {
    el.textContent = '对局已结束';
    if (hintBtn) hintBtn.classList.add('hidden');
    return;
  }
  const turnName = gameState.players && gameState.players[gameState.currentTurnIndex];
  const turnText = turnName
    ? `当前：${turnName.name}（${gameState.currentColor === 1 ? '红方' : '黑方'}）`
    : `当前：${gameState.currentColor === 1 ? '红方' : '黑方'}走棋`;
  el.textContent = turnText;
  if (hintBtn) {
    const isMyTurn = gameState.currentColor === myColor;
    hintBtn.classList.toggle('hidden', !(hasVip && isMyTurn));
  }
}

function drawBoard() {
  const theme = currentBoardTheme();
  const prefs = boardPrefs || getBoardPrefs();
  if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.drawBoardBackground === 'function') {
    BoardVisuals.drawBoardBackground(ctx, LOGICAL_W, LOGICAL_H, theme);
  } else {
    const bg = ctx.createLinearGradient(0, 0, LOGICAL_W, LOGICAL_H);
    bg.addColorStop(0, theme.from);
    bg.addColorStop(1, theme.to);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
  }

  ctx.strokeStyle = theme.line;
  ctx.lineWidth = 1;

  // 横线
  for (let i = 0; i < BOARD_ROWS; i++) {
    const y = CELL_SIZE + i * CELL_SIZE;
    ctx.beginPath();
    ctx.moveTo(CELL_SIZE, y);
    ctx.lineTo(CELL_SIZE + (BOARD_COLS - 1) * CELL_SIZE, y);
    ctx.stroke();
  }

  // 竖线
  for (let i = 0; i < BOARD_COLS; i++) {
    const x = CELL_SIZE + i * CELL_SIZE;
    if (i === 0 || i === BOARD_COLS - 1) {
      ctx.beginPath();
      ctx.moveTo(x, CELL_SIZE);
      ctx.lineTo(x, CELL_SIZE + (BOARD_ROWS - 1) * CELL_SIZE);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(x, CELL_SIZE);
      ctx.lineTo(x, CELL_SIZE * 5);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x, CELL_SIZE * 6);
      ctx.lineTo(x, CELL_SIZE + (BOARD_ROWS - 1) * CELL_SIZE);
      ctx.stroke();
    }
  }

  // 外框加粗
  ctx.lineWidth = 2;
  ctx.strokeRect(CELL_SIZE, CELL_SIZE, (BOARD_COLS - 1) * CELL_SIZE, (BOARD_ROWS - 1) * CELL_SIZE);
  ctx.lineWidth = 1;

  // 九宫格
  ctx.beginPath();
  ctx.moveTo(CELL_SIZE + 3 * CELL_SIZE, CELL_SIZE);
  ctx.lineTo(CELL_SIZE + 5 * CELL_SIZE, CELL_SIZE + 2 * CELL_SIZE);
  ctx.moveTo(CELL_SIZE + 5 * CELL_SIZE, CELL_SIZE);
  ctx.lineTo(CELL_SIZE + 3 * CELL_SIZE, CELL_SIZE + 2 * CELL_SIZE);
  ctx.moveTo(CELL_SIZE + 3 * CELL_SIZE, CELL_SIZE + (BOARD_ROWS - 1) * CELL_SIZE);
  ctx.lineTo(CELL_SIZE + 5 * CELL_SIZE, CELL_SIZE + (BOARD_ROWS - 3) * CELL_SIZE);
  ctx.moveTo(CELL_SIZE + 5 * CELL_SIZE, CELL_SIZE + (BOARD_ROWS - 1) * CELL_SIZE);
  ctx.lineTo(CELL_SIZE + 3 * CELL_SIZE, CELL_SIZE + (BOARD_ROWS - 3) * CELL_SIZE);
  ctx.stroke();

  // 传统折角花标：4 个炮位 + 10 个兵/卒位
  drawPositionMarks(theme);

  // 绘制楚河汉界
  const riverY = CELL_SIZE * 5.5;
  ctx.save();
  ctx.font = `${CELL_SIZE * 0.6}px "KaiTi", "STKaiti", "SimSun", serif`;
  ctx.fillStyle = theme.id === 'ink' ? '#a9b3bf' : (theme.id === 'kaya' ? '#7a4a1e' : theme.coord);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.globalAlpha = 0.88;
  const chuX = CELL_SIZE + CELL_SIZE * 2;
  ctx.fillText('楚', chuX - CELL_SIZE * 0.5, riverY);
  ctx.fillText('河', chuX + CELL_SIZE * 0.5, riverY);
  const hanX = CELL_SIZE + CELL_SIZE * 6;
  ctx.fillText('汉', hanX - CELL_SIZE * 0.5, riverY);
  ctx.fillText('界', hanX + CELL_SIZE * 0.5, riverY);
  ctx.restore();

  // 坐标刻度：上方阿拉伯数字 1-9，下方中文 九-一
  if (prefs.showCoords) {
    ctx.fillStyle = theme.coord;
    ctx.font = '11px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const padTop = CELL_SIZE * 0.45;
    const padBottom = LOGICAL_H - CELL_SIZE * 0.45;
    for (let c = 0; c < BOARD_COLS; c++) {
      const x = CELL_SIZE + c * CELL_SIZE;
      ctx.fillText(String(c + 1), x, padTop);
      ctx.fillText(CN_NUMS_BOTTOM[c], x, padBottom);
    }
  }

  // 绘制棋子
  if (gameState && gameState.board) {
    for (let r = 0; r < BOARD_ROWS; r++) {
      for (let c = 0; c < BOARD_COLS; c++) {
        const piece = gameState.board[r][c];
        if (piece !== 0) drawPiece(r, c, piece);
      }
    }
  }

  // 绘制最后一手
  if (gameState && gameState.lastMove) {
    drawLastMoveIndicator(gameState.lastMove);
  }

  // 绘制选中标记 + 合法落点提示
  if (selectedPiece) {
    drawSelectionIndicator(selectedPiece.row, selectedPiece.col);
    drawSelectedTargets(true);
  }

  // 悬停高亮（己方棋子 / 选中后的合法落点）
  drawHoverHighlight();

  // 绘制 AI 提示
  if (hintMove) {
    drawHintIndicator(hintMove.from, hintMove.to);
  }
  drawPreviewOverlay();
}

function drawPositionMarks(theme) {
  const col0 = CELL_SIZE;
  const row0 = CELL_SIZE;
  const points = [];
  // 4 个炮位（黑/红各二）
  const cannons = [[2, 1], [2, 7], [7, 1], [7, 7]];
  // 10 个兵/卒位（黑 5 + 红 5）
  const soldiers = [[3, 0], [3, 2], [3, 4], [3, 6], [3, 8], [6, 0], [6, 2], [6, 4], [6, 6], [6, 8]];
  for (const [r, c] of cannons) points.push([r, c]);
  for (const [r, c] of soldiers) points.push([r, c]);

  const gap = 3;
  const len = 5;
  ctx.save();
  ctx.strokeStyle = theme.line;
  ctx.lineWidth = 1;
  ctx.lineCap = 'butt';
  for (const [r, c] of points) {
    const x = col0 + c * CELL_SIZE;
    const y = row0 + r * CELL_SIZE;
    const sx = c === 0 ? [1] : (c === BOARD_COLS - 1 ? [-1] : [-1, 1]);
    const sy = [1, -1];
    for (const dx of sx) {
      for (const dy of sy) {
        // 横向短线
        ctx.beginPath();
        ctx.moveTo(x + dx * gap, y + dy * gap);
        ctx.lineTo(x + dx * (gap + len), y + dy * gap);
        ctx.stroke();
        // 竖向短线
        ctx.beginPath();
        ctx.moveTo(x + dx * gap, y + dy * gap);
        ctx.lineTo(x + dx * gap, y + dy * (gap + len));
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

function drawPiece(row, col, piece) {
  const x = CELL_SIZE + col * CELL_SIZE;
  const y = CELL_SIZE + row * CELL_SIZE;
  const radius = CELL_SIZE * 0.42;
  const isRed = piece <= 7;
  const prefs = boardPrefs || getBoardPrefs();
  const contrast = prefs.pieceStyle === 'contrast';
  const RED = '#b82e24';
  const INK = '#1e242b';

  ctx.save();
  // 柔和投影
  ctx.fillStyle = 'rgba(0, 0, 0, 0.26)';
  ctx.beginPath();
  ctx.arc(x + 1.5, y + 2.5, radius, 0, Math.PI * 2);
  ctx.fill();

  if (contrast) {
    // 高对比大字：纯白微暖底 + 粗深色边框 + 更大加粗字
    const g = ctx.createRadialGradient(x - radius * 0.3, y - radius * 0.35, radius * 0.1, x, y, radius);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(1, '#f4f1ea');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = isRed ? RED : INK;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, radius - 1.2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = isRed ? RED : INK;
    ctx.font = `900 ${CELL_SIZE * 0.6}px "Microsoft YaHei", "PingFang SC", "SimHei", sans-serif`;
  } else {
    // 经典木刻：暖米木面径向渐变 + 外圈立体边 + 内细圆圈
    const g = ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.4, radius * 0.1, x, y, radius);
    g.addColorStop(0, '#fdf1d2');
    g.addColorStop(0.55, '#f0dcae');
    g.addColorStop(1, '#d6b57a');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    // 外圈立体边
    ctx.strokeStyle = 'rgba(92, 66, 34, 0.62)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.stroke();
    // 内细圆圈
    ctx.strokeStyle = isRed ? 'rgba(184, 46, 36, 0.72)' : 'rgba(30, 36, 43, 0.62)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x, y, radius * 0.8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = isRed ? RED : INK;
    ctx.font = `bold ${CELL_SIZE * 0.52}px "KaiTi", "STKaiti", "Microsoft YaHei", serif`;
  }

  // 棋子文字
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(getPieceChar(piece), x, y + 1);
  ctx.restore();
}

function getPieceChar(piece) {
  const map = {
    1: '车', 2: '马', 3: '相', 4: '仕', 5: '帅', 6: '炮', 7: '兵',
    8: '車', 9: '馬', 10: '象', 11: '士', 12: '将', 13: '砲', 14: '卒'
  };
  return map[piece] || '';
}

function drawLastMoveIndicator(move) {
  const x = CELL_SIZE + move.toCol * CELL_SIZE;
  const y = CELL_SIZE + move.toRow * CELL_SIZE;
  const ink = currentBoardTheme().id === 'ink';
  ctx.strokeStyle = ink ? '#f0f3f6' : '#c62828';
  ctx.lineWidth = 2;
  ctx.strokeRect(x - 10, y - 10, 20, 20);
}

function drawSelectionIndicator(row, col) {
  const x = CELL_SIZE + col * CELL_SIZE;
  const y = CELL_SIZE + row * CELL_SIZE;
  ctx.strokeStyle = currentBoardTheme().id === 'ink' ? '#f0f3f6' : '#1d4ed8';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(x, y, CELL_SIZE * 0.44, 0, Math.PI * 2);
  ctx.stroke();
}

function drawHintIndicator(from, to) {
  // 绘制起点（绿色虚线圆）
  const x1 = CELL_SIZE + from.col * CELL_SIZE;
  const y1 = CELL_SIZE + from.row * CELL_SIZE;
  ctx.strokeStyle = '#0a0';
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.arc(x1, y1, CELL_SIZE * 0.38, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  
  // 绘制终点（绿色方框）
  const x2 = CELL_SIZE + to.col * CELL_SIZE;
  const y2 = CELL_SIZE + to.row * CELL_SIZE;
  ctx.strokeStyle = '#0a0';
  ctx.lineWidth = 2;
  ctx.strokeRect(x2 - 12, y2 - 12, 24, 24);
  
  // 绘制箭头
  ctx.strokeStyle = '#0a0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function highlightHint(from, to) {
  hintMove = { from, to };
  drawBoard();
  // 3秒后自动清除提示
  setTimeout(() => {
    hintMove = null;
    drawBoard();
  }, 3000);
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

function eventToCell(e) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const x = (e.clientX - rect.left) * (LOGICAL_W / rect.width);
  const y = (e.clientY - rect.top) * (LOGICAL_H / rect.height);
  const col = Math.round((x - CELL_SIZE) / CELL_SIZE);
  const row = Math.round((y - CELL_SIZE) / CELL_SIZE);
  if (row < 0 || row >= BOARD_ROWS || col < 0 || col >= BOARD_COLS) return null;
  return { row, col };
}

function drawSelectedTargets(includeHover) {
  if (!selectedPiece || !gameState || !gameState.board) return;
  const theme = currentBoardTheme();
  const ringColor = theme.id === 'ink' ? '#f0f3f6' : '#1d4ed8';
  ctx.save();
  ctx.strokeStyle = ringColor;
  ctx.lineWidth = 2;
  ctx.globalAlpha = 0.85;
  ctx.beginPath();
  ctx.arc(CELL_SIZE + selectedPiece.col * CELL_SIZE, CELL_SIZE + selectedPiece.row * CELL_SIZE, CELL_SIZE * 0.44, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 0.55;
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1.6;
  for (let r = 0; r < BOARD_ROWS; r++) {
    for (let c = 0; c < BOARD_COLS; c++) {
      const v = gameState.board[r][c];
      if (r === selectedPiece.row && c === selectedPiece.col) continue;
      if (includeHover && hoverCell && hoverCell.row === r && hoverCell.col === c) continue;
      if (v !== 0 && !(myColor === 1 ? v > 7 : v <= 7)) continue;
      const x = CELL_SIZE + c * CELL_SIZE;
      const y = CELL_SIZE + r * CELL_SIZE;
      const k = CELL_SIZE * 0.13;
      ctx.beginPath();
      ctx.moveTo(x - k, y - k); ctx.lineTo(x + k, y - k); ctx.lineTo(x + k, y + k); ctx.lineTo(x - k, y + k); ctx.closePath();
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawHoverHighlight() {
  const prefs = boardPrefs || getBoardPrefs();
  if (!prefs.showHover || !hoverCell || !gameState || gameState.winner || !gameState.board) return;
  if (!myColor || gameState.currentColor !== myColor) return;
  const { row, col } = hoverCell;
  const cellVal = gameState.board[row] && gameState.board[row][col];
  if (cellVal === undefined) return;
  const isMine = (myColor === 1 ? cellVal <= 7 : cellVal > 7);
  const isMyTurn = myColor === gameState.currentColor;
  if (!selectedPiece && isMyTurn && cellVal !== 0 && isMine) {
    // 悬停己方棋子：柔和圆环
    const theme = currentBoardTheme();
    ctx.save();
    ctx.strokeStyle = theme.id === 'ink' ? 'rgba(240, 243, 246, 0.75)' : 'rgba(29, 78, 216, 0.6)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(CELL_SIZE + col * CELL_SIZE, CELL_SIZE + row * CELL_SIZE, CELL_SIZE * 0.44, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    return;
  }
  if (selectedPiece && isMyTurn && !(selectedPiece.row === row && selectedPiece.col === col)) {
    // 选中后悬停在可落点：柔和角框
    const allowed = cellVal === 0 || (myColor === 1 ? cellVal > 7 : cellVal <= 7);
    if (!allowed) return;
    ctx.save();
    ctx.strokeStyle = currentBoardTheme().id === 'ink' ? 'rgba(240, 243, 246, 0.85)' : 'rgba(29, 78, 216, 0.8)';
    ctx.lineWidth = 2;
    const x = CELL_SIZE + col * CELL_SIZE;
    const y = CELL_SIZE + row * CELL_SIZE;
    const rad = CELL_SIZE * 0.46;
    const arm = CELL_SIZE * 0.18;
    ctx.beginPath();
    ctx.moveTo(x - rad, y - rad + arm); ctx.lineTo(x - rad, y - rad); ctx.lineTo(x - rad + arm, y - rad);
    ctx.moveTo(x + rad - arm, y - rad); ctx.lineTo(x + rad, y - rad); ctx.lineTo(x + rad, y - rad + arm);
    ctx.moveTo(x + rad, y + rad - arm); ctx.lineTo(x + rad, y + rad); ctx.lineTo(x + rad - arm, y + rad);
    ctx.moveTo(x - rad + arm, y + rad); ctx.lineTo(x - rad, y + rad); ctx.lineTo(x - rad, y + rad - arm);
    ctx.stroke();
    ctx.restore();
  }
}

function onBoardClick(e) {
  if (!gameState || gameState.winner) return;
  if (myColor !== gameState.currentColor) return;

  const cell = eventToCell(e);
  if (!cell) return;
  const { row, col } = cell;

  const clickedPiece = gameState.board[row][col];

  if (selectedPiece) {
    if (selectedPiece.row === row && selectedPiece.col === col) {
      selectedPiece = null;
      drawBoard();
      return;
    }

    if (clickedPiece === 0 || (myColor === 1 ? clickedPiece > 7 : clickedPiece <= 7)) {
      clearPlayerHintEval();
      socket.send('makeMove', {
        fromRow: selectedPiece.row,
        fromCol: selectedPiece.col,
        toRow: row,
        toCol: col
      });
    }
    selectedPiece = null;
  } else if (clickedPiece !== 0 && (myColor === 1 ? clickedPiece <= 7 : clickedPiece > 7)) {
    selectedPiece = { row, col };
    drawBoard();
  }
}
