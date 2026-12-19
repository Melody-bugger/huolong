/**
 * 象棋游戏主逻辑
 */

const BOARD_ROWS = 10;
const BOARD_COLS = 9;
const CELL_SIZE = 50;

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
  canvas.width = CELL_SIZE * (BOARD_COLS + 1);
  canvas.height = CELL_SIZE * (BOARD_ROWS + 1);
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
    case 'forcedLogout':
      xqShowNotification(msg.reason || '已退出登录', 'error', 4000);
      xqClearAuth();
      sessionStorage.removeItem('xq_room_id');
      try { socket.close(); } catch (_) {}
      setTimeout(() => { location.href = '/login.html'; }, 500);
      break;
    case 'hint':
      if (msg.move) {
        const { from, to } = msg.move;
        highlightHint(from, to);
        xqShowNotification('AI 已在棋盘标记建议着法', 'success', 3000);
      } else {
        xqShowNotification('AI 未找到合适的着法', 'warning', 2000);
      }
      break;
    case 'error':
      drawOfferPending = false;
      updateDrawButton();
      xqShowNotification(msg.message, 'error');
      break;
  }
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
  ctx.fillStyle = '#e8c872';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = '#333';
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
      // 上半部分（红方）
      ctx.beginPath();
      ctx.moveTo(x, CELL_SIZE);
      ctx.lineTo(x, CELL_SIZE * 5);
      ctx.stroke();
      // 下半部分（黑方）
      ctx.beginPath();
      ctx.moveTo(x, CELL_SIZE * 6);
      ctx.lineTo(x, CELL_SIZE + (BOARD_ROWS - 1) * CELL_SIZE);
      ctx.stroke();
    }
  }

  // 绘制楚河汉界
  const riverY = CELL_SIZE * 5.5;
  ctx.save();
  ctx.font = `${CELL_SIZE * 0.6}px "KaiTi", "STKaiti", serif`;
  ctx.fillStyle = '#8B4513';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  
  // 楚河
  const chuX = CELL_SIZE + CELL_SIZE * 2.5;
  ctx.fillText('楚', chuX - CELL_SIZE * 0.7, riverY);
  ctx.fillText('河', chuX + CELL_SIZE * 0.7, riverY);
  
  // 汉界
  const hanX = CELL_SIZE + CELL_SIZE * 5.5;
  ctx.fillText('汉', hanX - CELL_SIZE * 0.7, riverY);
  ctx.fillText('界', hanX + CELL_SIZE * 0.7, riverY);
  
  ctx.restore();

  // 九宫格
  ctx.beginPath();
  ctx.moveTo(CELL_SIZE + 3 * CELL_SIZE, CELL_SIZE);
  ctx.lineTo(CELL_SIZE + 5 * CELL_SIZE, CELL_SIZE + 2 * CELL_SIZE);
  ctx.moveTo(CELL_SIZE + 5 * CELL_SIZE, CELL_SIZE);
  ctx.lineTo(CELL_SIZE + 3 * CELL_SIZE, CELL_SIZE + 2 * CELL_SIZE);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(CELL_SIZE + 3 * CELL_SIZE, CELL_SIZE + (BOARD_ROWS - 1) * CELL_SIZE);
  ctx.lineTo(CELL_SIZE + 5 * CELL_SIZE, CELL_SIZE + (BOARD_ROWS - 3) * CELL_SIZE);
  ctx.moveTo(CELL_SIZE + 5 * CELL_SIZE, CELL_SIZE + (BOARD_ROWS - 1) * CELL_SIZE);
  ctx.lineTo(CELL_SIZE + 3 * CELL_SIZE, CELL_SIZE + (BOARD_ROWS - 3) * CELL_SIZE);
  ctx.stroke();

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

  // 绘制选中标记
  if (selectedPiece) {
    drawSelectionIndicator(selectedPiece.row, selectedPiece.col);
  }
  
  // 绘制 AI 提示
  if (hintMove) {
    drawHintIndicator(hintMove.from, hintMove.to);
  }
}

function drawPiece(row, col, piece) {
  const x = CELL_SIZE + col * CELL_SIZE;
  const y = CELL_SIZE + row * CELL_SIZE;
  const radius = CELL_SIZE * 0.42;
  const isRed = piece <= 7;

  // 棋子背景
  ctx.fillStyle = '#fff8dc';
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();

  // 边框
  ctx.strokeStyle = isRed ? '#cc0000' : '#333';
  ctx.lineWidth = 2;
  ctx.stroke();

  // 棋子文字
  ctx.fillStyle = isRed ? '#cc0000' : '#333';
  ctx.font = `bold ${CELL_SIZE * 0.55}px "Microsoft YaHei", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(getPieceChar(piece), x, y + 2);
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
  ctx.strokeStyle = '#f00';
  ctx.lineWidth = 2;
  ctx.strokeRect(x - 10, y - 10, 20, 20);
}

function drawSelectionIndicator(row, col) {
  const x = CELL_SIZE + col * CELL_SIZE;
  const y = CELL_SIZE + row * CELL_SIZE;
  ctx.strokeStyle = '#00f';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(x, y, CELL_SIZE * 0.42, 0, Math.PI * 2);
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

function onBoardClick(e) {
  if (!gameState || gameState.winner) return;
  if (myColor !== gameState.currentColor) return;

  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const x = (e.clientX - rect.left) * scaleX;
  const y = (e.clientY - rect.top) * scaleY;
  const col = Math.round((x - CELL_SIZE) / CELL_SIZE);
  const row = Math.round((y - CELL_SIZE) / CELL_SIZE);

  if (row < 0 || row >= BOARD_ROWS || col < 0 || col >= BOARD_COLS) return;

  const clickedPiece = gameState.board[row][col];

  if (selectedPiece) {
    if (selectedPiece.row === row && selectedPiece.col === col) {
      selectedPiece = null;
      drawBoard();
      return;
    }

    if (clickedPiece === 0 || (myColor === 1 ? clickedPiece > 7 : clickedPiece <= 7)) {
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
