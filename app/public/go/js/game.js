/**
 * 围棋游戏主逻辑
 */

const params = new URLSearchParams(location.search);
const roomId = parseInt(params.get('roomId')) || parseInt(sessionStorage.getItem('go_room_id'));

const BOARD_SIZE = 19;
const CELL_SIZE = 36;

let socket;
let gameState = null;
let myColor = null;
let canvas, ctx;
let lastMove = null;
let roomJoined = false;
const disconnectCountdowns = {};
let aiHintPosition = null;
let hasVip = false;
let lastRoomPlayers = null;
let turnTimerInterval = null;
let turnTimerLastTickSec = -1;
let drawOfferPending = false;
let drawOfferBarTimer = null;

window.addEventListener('DOMContentLoaded', () => {
  sessionStorage.removeItem('go_navigating_to_game');
  applyGoTheme();
  canvas = document.getElementById('board');
  ctx = canvas.getContext('2d');
  canvas.width = CELL_SIZE * (BOARD_SIZE + 1);
  canvas.height = CELL_SIZE * (BOARD_SIZE + 1);
  canvas.addEventListener('click', onBoardClick);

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
    goGoHome();
  });

  document.getElementById('passBtn').addEventListener('click', () => {
    socket.send('placeStone', { pass: true });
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
    socket.send('leaveRoom');
    sessionStorage.removeItem('go_room_id');
    goGoHome();
  });

  document.getElementById('aiHintBtn').addEventListener('click', requestAiHint);
  if (typeof SoundFX !== 'undefined' && SoundFX) {
    SoundFX.bindToggleButton('soundToggleBtn');
  }

  hasVip = refreshBoardVipAccess((vip) => {
    hasVip = vip;
    updateStatus();
  });

  socket = new GoSocket(onMessage, onOpen, onClose);
  socket.connect();
});

function onOpen() {
  hideReconnectOverlay();
  socket.send('identify', { playerId: getGoPlayerId(), name: getGoPlayerName(), roomId });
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
      socket.send('joinRoom', { roomId, playerId: getGoPlayerId(), playerName: getGoPlayerName() });
      break;
    case 'spectating':
      hideReconnectOverlay();
      if (typeof window.mountSpectateBanner === 'function') {
        window.mountSpectateBanner('go', roomId, (msg.gameState && msg.gameState.spectatorCount) || 1);
      }
      if (msg.gameState) applyState(msg.gameState, msg.roomInfo);
      document.querySelectorAll('.game-controls, .board-controls, .game-actions').forEach(el => { el.style.display = 'none'; });
      break;
    case 'spectatorCount':
      if (typeof window.updateSpectateCount === 'function') window.updateSpectateCount(msg.count || 0, roomId);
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
        showGameEndOverlay(msg.finishedState.winner, msg.finishedState.winnerColor, msg.finishedState.score, msg.finishedState.reason, msg.finishedState.matchId);
      } else if (!gameState) {
        drawBoard();
      }
      break;
    case 'rematchWaiting':
      goShowNotification(msg.message || '等待对手确认再来一局...', 'info', 3000);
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
      drawOfferPending = false;
      hideDrawOfferBar();
      applyState(msg.gameState);
      if (typeof SoundFX !== 'undefined' && SoundFX) {
        SoundFX.playMove();
        if (gameState && !gameState.winner && myColor && gameState.currentColor === myColor) {
          setTimeout(() => { try { SoundFX.playTurn(); } catch (_) {} }, 120);
        }
      }
      break;
    case 'turnTimer':
      syncTurnTimer(msg.turnDeadlineAt, msg.turnTimeoutSec);
      break;
    case 'drawOfferSent':
      drawOfferPending = true;
      updateDrawButton();
      goShowNotification(`已向对方发起求和（本局剩余 ${msg.remainChances ?? 0} 次机会）`, 'info', 3000);
      break;
    case 'drawOffered':
      showDrawOfferBar(msg.fromName, msg.expiresAt, msg.timeoutSec);
      break;
    case 'drawDeclined':
      drawOfferPending = false;
      hideDrawOfferBar();
      updateDrawButton();
      goShowNotification(msg.message || '对方拒绝了求和请求', 'info', 2600);
      break;
    case 'gameEnd':
      drawOfferPending = false;
      clearTurnTimer();
      hideDrawOfferBar();
      applyState(msg.gameState);
      showGameEndOverlay(msg.winner, msg.winnerColor, msg.score, msg.reason, msg.matchId);
      break;
    case 'gameAborted':
      clearTurnTimer();
      hideDrawOfferBar();
      goShowNotification(msg.message, 'error', 4000);
      setTimeout(() => goGoHome(), 3000);
      break;
    case 'forceReturnLobby':
      clearTurnTimer();
      hideDrawOfferBar();
      goShowNotification(msg.message, 'error', 5000);
      setTimeout(() => {
        sessionStorage.removeItem('go_room_id');
        socket.close();
        goGoHome();
      }, 3000);
      break;
    case 'playerReconnected':
      if (disconnectCountdowns[msg.playerName]) {
        clearInterval(disconnectCountdowns[msg.playerName].timerId);
        delete disconnectCountdowns[msg.playerName];
      }
      goShowNotification(`${msg.playerName} 重新连接`, 'success', 2000);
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
            goShowNotification(`${name} 断线超时，本局将结束`, 'error', 4000);
            return;
          }
          goShowNotification(`${name} 已断开连接，等待重连（${remain}秒）`, 'error', 1200);
          remain--;
        };
        tick();
        const id = setInterval(tick, 1000);
        disconnectCountdowns[name] = { timerId: id };
      })(msg.playerName);
      break;
    case 'forcedLogout':
      goShowNotification(msg.reason || '已退出登录', 'error', 4000);
      goClearAuth();
      sessionStorage.removeItem('go_room_id');
      try { socket.close(); } catch (_) {}
      setTimeout(() => { location.href = '/login.html'; }, 500);
      break;
    case 'error':
      drawOfferPending = false;
      updateDrawButton();
      goShowNotification(msg.message, 'error');
      break;
    case 'aiHint':
      handleAiHint(msg);
      break;
  }
}

function showGameEndOverlay(winner, winnerColor, score, reason, matchId) {
  const overlay = document.getElementById('gameEndOverlay');
  const text = document.getElementById('gameEndWinner');
  const scoreDiv = document.getElementById('gameScore');
  if (!overlay || !text) return;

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

  if (score) {
    scoreDiv.innerHTML = `<p>黑方：${score.black.toFixed(1)} 子</p><p>白方：${score.white.toFixed(1)} 子（含贴目 ${score.komi}）</p>`;
    scoreDiv.style.display = 'block';
  } else {
    scoreDiv.style.display = 'none';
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
    goShowNotification('连接已断开，请刷新页面后重试', 'error');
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
  aiHintPosition = null; // 清除 AI 提示
  const playerName = getGoPlayerName();
  
  if (roomInfo && roomInfo.players) {
    lastRoomPlayers = roomInfo.players;
    const me = roomInfo.players.find(p => p.name === playerName);
    if (me) {
      myColor = me.position === 'black' ? 1 : 2;
      console.log('[go] applyState (from roomInfo) - myColor:', myColor, 'position:', me.position);
    }
  }
  if (!myColor && state.players) {
    const me = state.players.find(p => p.name === playerName);
    if (me) {
      myColor = me.position === 'black' ? 1 : 2;
      console.log('[go] applyState (from state.players) - myColor:', myColor, 'position:', me.position);
    }
  }
  
  console.log('[go] applyState 完成 - myColor:', myColor, 'currentColor:', state.currentColor, 'players:', state.players);
  
  drawBoard();
  updateStatus();
  updateDrawButton();
  if (state && !state.winner && state.turnDeadlineAt && state.turnTimeoutSec) {
    syncTurnTimer(state.turnDeadlineAt, state.turnTimeoutSec);
  } else if (!state || state.winner || hasBotInGame()) {
    clearTurnTimer();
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
  
  const turnText = gameState.currentColor === 1 ? '黑棋' : '白棋';
  el.textContent = `当前：${turnText}行棋`;
  
  // 仅 VIP 且轮到自己行棋时显示 AI 提示按钮
  if (aiBtn) {
    const isMyTurn = gameState.currentColor === myColor;
    aiBtn.classList.toggle('hidden', !(hasVip && isMyTurn));
  }
}

function drawBoard() {
  ctx.fillStyle = '#dcb35c';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = '#333';
  ctx.lineWidth = 1;

  // 横线
  for (let i = 0; i < BOARD_SIZE; i++) {
    const y = CELL_SIZE + i * CELL_SIZE;
    ctx.beginPath();
    ctx.moveTo(CELL_SIZE, y);
    ctx.lineTo(CELL_SIZE + (BOARD_SIZE - 1) * CELL_SIZE, y);
    ctx.stroke();
  }

  // 竖线
  for (let i = 0; i < BOARD_SIZE; i++) {
    const x = CELL_SIZE + i * CELL_SIZE;
    ctx.beginPath();
    ctx.moveTo(x, CELL_SIZE);
    ctx.lineTo(x, CELL_SIZE + (BOARD_SIZE - 1) * CELL_SIZE);
    ctx.stroke();
  }

  // 星位（天元和四个角星）
  const starPoints = [
    [3, 3], [3, 9], [3, 15],
    [9, 3], [9, 9], [9, 15],
    [15, 3], [15, 9], [15, 15]
  ];
  ctx.fillStyle = '#333';
  for (const [r, c] of starPoints) {
    const x = CELL_SIZE + c * CELL_SIZE;
    const y = CELL_SIZE + r * CELL_SIZE;
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  // 绘制棋子
  if (gameState && gameState.board) {
    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        const piece = gameState.board[r][c];
        if (piece !== 0) {
          drawStone(r, c, piece);
        }
      }
    }
  }

  // 绘制最后一手
  if (gameState && gameState.lastMove && !gameState.lastMove.pass) {
    drawLastMoveIndicator(gameState.lastMove);
  }

  // 绘制 AI 提示
  if (aiHintPosition && gameState && !gameState.winner) {
    const { row, col } = aiHintPosition;
    if (gameState.board && gameState.board[row] && gameState.board[row][col] === 0) {
      drawAiHint(row, col);
    } else {
      aiHintPosition = null;
    }
  }
}

function drawStone(row, col, color) {
  const x = CELL_SIZE + col * CELL_SIZE;
  const y = CELL_SIZE + row * CELL_SIZE;
  const radius = CELL_SIZE * 0.42;

  // 阴影
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath();
  ctx.arc(x + 2, y + 2, radius, 0, Math.PI * 2);
  ctx.fill();

  // 棋子
  const grad = ctx.createRadialGradient(x - 4, y - 4, 2, x, y, radius);
  if (color === 1) {
    grad.addColorStop(0, '#666');
    grad.addColorStop(1, '#000');
  } else {
    grad.addColorStop(0, '#fff');
    grad.addColorStop(1, '#ccc');
  }
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#333';
  ctx.lineWidth = 1;
  ctx.stroke();
}

function drawLastMoveIndicator(move) {
  const x = CELL_SIZE + move.col * CELL_SIZE;
  const y = CELL_SIZE + move.row * CELL_SIZE;
  ctx.strokeStyle = '#f00';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(x, y, CELL_SIZE * 0.25, 0, Math.PI * 2);
  ctx.stroke();
}

function onBoardClick(e) {
  if (!gameState || gameState.winner) return;
  
  console.log('[go] 点击棋盘 - myColor:', myColor, 'currentColor:', gameState.currentColor, 'playerName:', getGoPlayerName());
  
  if (myColor !== gameState.currentColor) {
    goShowNotification('还没轮到你', 'error');
    return;
  }

  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const x = (e.clientX - rect.left) * scaleX;
  const y = (e.clientY - rect.top) * scaleY;
  const col = Math.round((x - CELL_SIZE) / CELL_SIZE);
  const row = Math.round((y - CELL_SIZE) / CELL_SIZE);

  if (row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) return;

  socket.send('placeStone', { row, col });
}

function requestAiHint() {
  if (!gameState || gameState.winner) {
    goShowNotification('对局未进行中', 'error');
    return;
  }
  
  if (myColor !== gameState.currentColor) {
    goShowNotification('还没轮到你', 'error');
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
  
  if (!msg.row && msg.row !== 0 || !msg.col && msg.col !== 0) {
    goShowNotification('AI 暂无推荐落子', 'error');
    return;
  }
  
  aiHintPosition = { row: msg.row, col: msg.col };
  
  let message = `AI 推荐: ${String.fromCharCode(65 + msg.col)}${msg.row + 1}`;
  if (msg.winRate !== null && msg.winRate !== undefined) {
    message += ` (胜率: ${(msg.winRate * 100).toFixed(1)}%)`;
  }
  if (msg.source === 'katago') {
    message += ' [KataGo]';
  } else if (msg.source === 'builtin') {
    message += ' [内置AI]';
  }
  
  goShowNotification(message, 'success', 8000);
  drawBoard();
}

function drawAiHint(row, col) {
  const x = CELL_SIZE + col * CELL_SIZE;
  const y = CELL_SIZE + row * CELL_SIZE;
  
  ctx.save();
  ctx.strokeStyle = '#00ff00';
  ctx.lineWidth = 3;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.arc(x, y, CELL_SIZE * 0.4, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
  
  ctx.fillStyle = 'rgba(0, 255, 0, 0.3)';
  ctx.beginPath();
  ctx.arc(x, y, CELL_SIZE * 0.3, 0, Math.PI * 2);
  ctx.fill();
}

