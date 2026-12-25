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
let aiAnalysisEnabled = false;
let aiCandidates = [];
let hoveredCandidateIdx = -1;
let lastEngineScore = null;
let analysisTimer = null;
let analysisRequestedMoveCount = -1;
let analysisInFlightMoveCount = null;
let analysisResultMoveCount = -1;
let lastBoardMoveCount = -1;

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
  updateEngineScoreDisplay();
  updateAiAnalysisButton();
  const aiAnalysisToggleBtn = document.getElementById('aiAnalysisToggleBtn');
  if (aiAnalysisToggleBtn) aiAnalysisToggleBtn.addEventListener('click', toggleAiAnalysis);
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
      resetAiAnalysisForNewGame();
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
      handleAnalysisError(msg && msg.message);
      gkShowNotification(msg.message, 'error');
      break;
    case 'aiHint':
      handleAiHint(msg);
      break;
    case 'aiAnalysis':
      handleAiAnalysis(msg);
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

function getGameMoveCount(state) {
  const s = state || gameState;
  return s && Array.isArray(s.moveHistory) ? s.moveHistory.length : 0;
}

function clearAnalysisTimer() {
  if (analysisTimer) {
    clearTimeout(analysisTimer);
    analysisTimer = null;
  }
}

function updateAiAnalysisButton() {
  const btn = document.getElementById('aiAnalysisToggleBtn');
  if (!btn) return;
  const busy = analysisInFlightMoveCount !== null;
  btn.textContent = busy ? 'AI 分析中...' : (aiAnalysisEnabled ? '关闭 AI 分析' : '开启 AI 分析');
  btn.setAttribute('aria-pressed', aiAnalysisEnabled ? 'true' : 'false');
  btn.classList.toggle('active', aiAnalysisEnabled);
  btn.title = aiAnalysisEnabled
    ? '持续分析：轮到你落子自动刷新 Top-3 候选点，悬停候选显示变化图'
    : '开启持续 AI 候选点分析（人机局/观战可用）';
}

function updateEngineScoreDisplay() {
  const wrap = document.querySelector('.bp-eval-wrap');
  if (!wrap) return;
  let el = document.getElementById('engineScoreText');
  if (!el) {
    el = document.createElement('div');
    el.id = 'engineScoreText';
    el.className = 'bp-eval-text';
    el.setAttribute('aria-live', 'polite');
    wrap.appendChild(el);
  }
  let text = '';
  if (lastEngineScore && typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.formatEngineScore === 'function') {
    text = BoardVisuals.formatEngineScore(lastEngineScore, '黑', '白');
  }
  el.textContent = text;
  el.classList.toggle('hidden', !text);
}

function resetAiAnalysisForNewGame() {
  aiAnalysisEnabled = false;
  clearAnalysisTimer();
  aiCandidates = [];
  hoveredCandidateIdx = -1;
  lastEngineScore = null;
  analysisRequestedMoveCount = -1;
  analysisInFlightMoveCount = null;
  analysisResultMoveCount = -1;
  lastBoardMoveCount = -1;
  updateEngineScoreDisplay();
  updateAiAnalysisButton();
}

function clearAnalysisOverlay() {
  clearAnalysisTimer();
  aiCandidates = [];
  hoveredCandidateIdx = -1;
  lastEngineScore = null;
  analysisRequestedMoveCount = -1;
  analysisInFlightMoveCount = null;
  analysisResultMoveCount = -1;
  updateEngineScoreDisplay();
}

function handleAnalysisError(message) {
  if (analysisInFlightMoveCount !== null) {
    analysisInFlightMoveCount = null;
    analysisRequestedMoveCount = -1;
    updateAiAnalysisButton();
  }
  const text = String(message || '');
  if (aiAnalysisEnabled && /人人对局|持续 AI 分析|未进入房间|房间不存在|对局未进行中/.test(text)) {
    aiAnalysisEnabled = false;
    clearAnalysisTimer();
    analysisRequestedMoveCount = -1;
    analysisResultMoveCount = -1;
    analysisInFlightMoveCount = null;
    aiCandidates = [];
    hoveredCandidateIdx = -1;
    lastEngineScore = null;
    updateEngineScoreDisplay();
    updateAiAnalysisButton();
    drawBoard();
  }
}

function toggleAiAnalysis() {
  if (aiAnalysisEnabled) disableAiAnalysis();
  else enableAiAnalysis();
}

function enableAiAnalysis() {
  if (!gameState) {
    gkShowNotification('对局尚未开始', 'error');
    updateAiAnalysisButton();
    return;
  }
  aiAnalysisEnabled = true;
  hoveredCandidateIdx = -1;
  analysisRequestedMoveCount = -1;
  analysisInFlightMoveCount = null;
  analysisResultMoveCount = -1;
  updateAiAnalysisButton();
  scheduleAutoAnalysis(true);
}

function disableAiAnalysis() {
  aiAnalysisEnabled = false;
  clearAnalysisTimer();
  analysisRequestedMoveCount = -1;
  analysisInFlightMoveCount = null;
  analysisResultMoveCount = -1;
  aiCandidates = [];
  hoveredCandidateIdx = -1;
  lastEngineScore = null;
  updateEngineScoreDisplay();
  updateAiAnalysisButton();
  drawBoard();
}

function scheduleAutoAnalysis(immediate, expectedMoveCount) {
  if (!aiAnalysisEnabled) return;
  if (!gameState || gameState.winner) return;
  if (!isSpectatingNow() && hasBotInGame()) {
    if (!myColor || gameState.currentColor !== myColor) return;
  }
  clearAnalysisTimer();
  const delay = immediate ? 0 : (isSpectatingNow() ? 150 : 120);
  const moveCount = expectedMoveCount !== undefined && expectedMoveCount !== null ? expectedMoveCount : getGameMoveCount();
  const run = () => {
    analysisTimer = null;
    if (!aiAnalysisEnabled) return;
    if (!gameState || gameState.winner) return;
    if (getGameMoveCount() !== moveCount) return;
    requestAnalysis();
  };
  if (delay > 0) analysisTimer = setTimeout(run, delay);
  else run();
}

function scheduleAutoAnalysisForState(state) {
  if (!aiAnalysisEnabled || !state || state.winner) return;
  const moveCount = getGameMoveCount(state);
  if (analysisInFlightMoveCount === moveCount || analysisResultMoveCount === moveCount || analysisRequestedMoveCount === moveCount) return;
  if (isSpectatingNow()) {
    scheduleAutoAnalysis(false, moveCount);
    return;
  }
  if (hasBotInGame()) {
    if (!myColor || state.currentColor !== myColor) return;
    scheduleAutoAnalysis(false, moveCount);
  }
}

function requestAnalysis() {
  if (!aiAnalysisEnabled) return;
  const moveCount = getGameMoveCount();
  if (analysisInFlightMoveCount === moveCount || analysisResultMoveCount === moveCount || analysisRequestedMoveCount === moveCount) return;
  if (!socket) {
    analysisInFlightMoveCount = null;
    updateAiAnalysisButton();
    gkShowNotification('连接已断开，请稍后重试', 'error');
    return;
  }
  const ok = socket.send('requestAnalysis', {});
  if (!ok) {
    analysisInFlightMoveCount = null;
    aiAnalysisEnabled = false;
    updateAiAnalysisButton();
    gkShowNotification('连接已断开，请稍后重试', 'error');
    return;
  }
  analysisInFlightMoveCount = moveCount;
  analysisRequestedMoveCount = moveCount;
  updateAiAnalysisButton();
}

function normalizeEngineScore(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = raw.type === 'cp' || raw.type === 'mate' ? raw.type : null;
  const value = Number(raw.value);
  if (!type || !Number.isFinite(value)) return null;
  return { type, value };
}

function normalizeGomokuPv(rawPv) {
  if (!Array.isArray(rawPv)) return [];
  const out = [];
  for (let i = 0; i < rawPv.length; i++) {
    const item = rawPv[i];
    if (!item) continue;
    if (typeof item === 'object') {
      const row = Number(item.row);
      const col = Number(item.col);
      if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) continue;
      out.push({ row, col, label: typeof item.label === 'string' ? item.label : '' });
    } else if (typeof item === 'string') {
      const m = /^([a-oA-O])(\d{1,2})$/.exec(item.trim());
      if (!m) continue;
      const col = m[1].toLowerCase().charCodeAt(0) - 97;
      const num = parseInt(m[2], 10);
      if (num < 1 || num > BOARD_SIZE || col < 0 || col >= BOARD_SIZE) continue;
      out.push({ row: BOARD_SIZE - num, col, label: item.toUpperCase() });
    }
    if (out.length >= 6) break;
  }
  return out;
}

function handleAiAnalysis(msg) {
  analysisInFlightMoveCount = null;
  updateAiAnalysisButton();
  if (!aiAnalysisEnabled) return;
  const currentMoveCount = getGameMoveCount();
  const msgMoveCount = msg && msg.moveCount != null && Number.isFinite(Number(msg.moveCount))
    ? Number(msg.moveCount)
    : currentMoveCount;
  if (msgMoveCount !== currentMoveCount) return;
  const wr = msg && typeof msg.evalWinrate === 'number' && Number.isFinite(msg.evalWinrate) ? msg.evalWinrate : null;
  if (boardPanels && typeof boardPanels.updateEval === 'function') {
    boardPanels.updateEval(wr, true);
  }
  const raw = msg && Array.isArray(msg.candidates) ? msg.candidates : [];
  aiCandidates = raw.filter((c) => {
    if (!c) return false;
    const row = Number(c.row);
    const col = Number(c.col);
    return Number.isInteger(row) && Number.isInteger(col) && row >= 0 && row < BOARD_SIZE && col >= 0 && col < BOARD_SIZE;
  }).map((c) => ({
    row: Number(c.row),
    col: Number(c.col),
    winratePct: typeof c.winratePct === 'number' && Number.isFinite(c.winratePct) ? c.winratePct : null,
    score: normalizeEngineScore(c.score),
    pv: normalizeGomokuPv(c.pv)
  }));
  hoveredCandidateIdx = -1;
  lastEngineScore = normalizeEngineScore(msg && msg.score);
  analysisResultMoveCount = msgMoveCount;
  updateEngineScoreDisplay();
  drawBoard();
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
  const prevMoveCount = lastBoardMoveCount;
  const nextMoveCount = getGameMoveCount(state);
  const moveCountChanged = nextMoveCount !== prevMoveCount;
  gameState = state;
  lastBoardMoveCount = nextMoveCount;
  aiHintPosition = null; // 清除 AI 提示
  if (moveCountChanged) {
    clearAnalysisTimer();
    analysisInFlightMoveCount = null;
    analysisRequestedMoveCount = -1;
    analysisResultMoveCount = -1;
    aiCandidates = [];
    hoveredCandidateIdx = -1;
    lastEngineScore = null;
    updateEngineScoreDisplay();
  }
  if (state && state.winner) {
    clearAnalysisTimer();
    analysisInFlightMoveCount = null;
    aiCandidates = [];
    hoveredCandidateIdx = -1;
  }
  updateAiAnalysisButton();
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
  updateCnMoveHint(state);
  scheduleAutoAnalysisForState(state);
}

// Stage 93 Task 3.3: 中文棋型/招法提示（仅人机或观战模式启用；人人对局严禁泄露）
let _cnHintPrevBoard = null;
let _cnHintPrevEval = null;
let _cnHintLastMoveCount = -1;
function cloneCnHintBoard(board) {
  return Array.isArray(board) ? board.map(r => (Array.isArray(r) ? r.slice() : r)) : null;
}
function updateCnMoveHint(state) {
  const host = document.getElementById('statusBar');
  if (!host) return;
  let pill = document.getElementById('moveHintCnBar');
  const allowed = !!(isSpectatingNow() || hasBotInGame());
  if (!allowed || !state || !state.lastMove || typeof describeMoveHint !== 'function') {
    if (pill) pill.classList.add('hidden');
    _cnHintPrevBoard = state ? cloneCnHintBoard(state.board) : null;
    _cnHintPrevEval = null;
    _cnHintLastMoveCount = getGameMoveCount(state);
    return;
  }
  const curCount = getGameMoveCount(state);
  const evalObj = state.lastEval && typeof state.lastEval === 'object' ? state.lastEval : null;
  const currEval = evalObj && typeof evalObj.firstSideWinrate === 'number' && Number.isFinite(evalObj.firstSideWinrate) ? evalObj.firstSideWinrate : null;
  if (curCount !== _cnHintLastMoveCount) {
    const moveObj = Object.assign({}, state.lastMove);
    const hasEvalPair = (typeof _cnHintPrevEval === 'number' && Number.isFinite(_cnHintPrevEval) && currEval !== null);
    const movedColor = (moveObj.color === 1 || moveObj.color === 2) ? moveObj.color : (curCount % 2 === 1 ? 1 : 2);
    const isFirstMover = movedColor === 1;
    const hint = describeMoveHint({
      gameType: 'gomoku',
      boardBefore: _cnHintPrevBoard,
      boardAfter: state.board,
      move: moveObj,
      prevEval: hasEvalPair ? (isFirstMover ? _cnHintPrevEval : 100 - _cnHintPrevEval) : null,
      currEval: hasEvalPair ? (isFirstMover ? currEval : 100 - currEval) : null
    });
    _cnHintPrevBoard = cloneCnHintBoard(state.board);
    _cnHintPrevEval = currEval;
    _cnHintLastMoveCount = curCount;
    if (!hint || !hint.label) {
      if (pill) pill.classList.add('hidden');
      return;
    }
    if (!pill) {
      pill = document.createElement('span');
      pill.id = 'moveHintCnBar';
      pill.className = 'move-hint-cn';
      host.insertAdjacentElement('afterend', pill);
    }
    pill.className = 'move-hint-cn sev-' + (hint.severity || 'normal');
    pill.textContent = hint.detail ? (hint.label + ' · ' + hint.detail) : hint.label;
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

  drawGomokuMoveNumbers();
  
  // 绘制 AI 提示
  if (aiHintPosition && !gameState.winner) {
    const { row, col } = aiHintPosition;
    if (gameState.board && gameState.board[row] && gameState.board[row][col] === 0) {
      drawAiHint(row, col);
    } else {
      aiHintPosition = null;
    }
  }
  drawAiCandidates();
  drawHoveredPvVariation();
  drawPreviewOverlay();
}

function drawGomokuMoveNumbers() {
  if (!gameState || !gameState.board || !gameState.moveHistory) return;
  const prefs = getBoardPrefs();
  const mode = prefs && prefs.moveNumberMode ? prefs.moveNumberMode : 'none';
  if (mode === 'none') return;
  if (typeof BoardVisuals === 'undefined' || !BoardVisuals || typeof BoardVisuals.drawMoveNumber !== 'function') return;
  const hist = Array.isArray(gameState.moveHistory) ? gameState.moveHistory : [];
  if (!hist.length) return;
  const total = hist.length;
  const numbers = Array.from({ length: BOARD_SIZE }, () => new Array(BOARD_SIZE).fill(0));
  for (let i = 0; i < hist.length; i++) {
    const mv = hist[i];
    if (!mv) continue;
    const row = Number(mv.row);
    const col = Number(mv.col);
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) continue;
    numbers[row][col] = i + 1;
  }
  const radius = CELL * 0.4;
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const num = numbers[r][c];
      if (num <= 0) continue;
      const stoneColor = gameState.board[r] ? gameState.board[r][c] : 0;
      if (!stoneColor) continue;
      const show = typeof BoardVisuals.shouldShowMoveNumber === 'function'
        ? BoardVisuals.shouldShowMoveNumber(num, total, mode)
        : false;
      if (!show) continue;
      BoardVisuals.drawMoveNumber(ctx, (c + 1) * CELL, (r + 1) * CELL, num, stoneColor, radius);
    }
  }
}

function formatCandidateAdvantage(score) {
  if (!score || typeof score !== 'object') return '';
  const v = Number(score.value);
  if (!Number.isFinite(v)) return '';
  if (score.type === 'mate') return `杀${Math.abs(v)}`;
  if (score.type === 'cp') {
    const pawn = v / 100;
    return `${pawn >= 0 ? '+' : '-'}${Math.abs(pawn).toFixed(1)}`;
  }
  return '';
}

function drawCandidateText(text, x, y, size) {
  ctx.font = `bold ${size}px "Microsoft YaHei", "PingFang SC", sans-serif`;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.68)';
  ctx.lineWidth = Math.max(2, size * 0.26);
  ctx.strokeText(text, x, y);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, x, y);
}

function drawAiCandidates() {
  if (!aiAnalysisEnabled || !aiCandidates.length || !gameState || gameState.winner) return;
  const palette = [
    { stroke: 'rgba(34, 197, 94, 0.85)', fill: 'rgba(34, 197, 94, 0.22)' },
    { stroke: 'rgba(59, 130, 246, 0.78)', fill: 'rgba(59, 130, 246, 0.20)' },
    { stroke: 'rgba(249, 115, 22, 0.75)', fill: 'rgba(249, 115, 22, 0.20)' }
  ];
  const radius = CELL * 0.44;
  const board = gameState.board;
  for (let i = 0; i < aiCandidates.length; i++) {
    const cand = aiCandidates[i];
    if (!cand) continue;
    const row = Number(cand.row);
    const col = Number(cand.col);
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) continue;
    if (board && board[row] && board[row][col] !== 0) continue;
    const x = (col + 1) * CELL;
    const y = (row + 1) * CELL;
    const colors = palette[Math.min(i, palette.length - 1)];
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = colors.fill;
    ctx.fill();
    ctx.strokeStyle = colors.stroke;
    ctx.lineWidth = 2.4;
    ctx.stroke();
    const hasWr = typeof cand.winratePct === 'number' && Number.isFinite(cand.winratePct);
    const wrText = hasWr ? `${Math.round(cand.winratePct)}%` : '';
    const scText = formatCandidateAdvantage(cand.score);
    if (wrText || scText) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      if (wrText && scText) {
        drawCandidateText(wrText, x, y - 5, 9);
        drawCandidateText(scText, x, y + 6, 8);
      } else {
        drawCandidateText(wrText || scText, x, y, 9);
      }
    }
    ctx.restore();
  }
}

function drawHoveredPvVariation() {
  if (!aiAnalysisEnabled || hoveredCandidateIdx < 0 || !aiCandidates.length || !gameState || gameState.winner) return;
  const cand = aiCandidates[hoveredCandidateIdx];
  if (!cand || !Array.isArray(cand.pv) || !cand.pv.length) return;
  if (typeof BoardVisuals === 'undefined' || !BoardVisuals || typeof BoardVisuals.drawGomokuPv !== 'function') return;
  BoardVisuals.drawGomokuPv(
    ctx,
    cand.pv,
    gameState.currentColor === 2 ? 2 : 1,
    (row, col) => ({ x: (col + 1) * CELL, y: (row + 1) * CELL }),
    CELL * 0.4
  );
}

function findCandidateAtCell(cell) {
  if (!cell || !aiAnalysisEnabled || !aiCandidates.length || !gameState || !gameState.board) return -1;
  for (let i = 0; i < aiCandidates.length; i++) {
    const c = aiCandidates[i];
    if (!c || c.row !== cell.row || c.col !== cell.col) continue;
    if (gameState.board[c.row] && gameState.board[c.row][c.col] !== 0) continue;
    return i;
  }
  return -1;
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
  const cell = eventToCell(e);
  const prev = hoverCell;
  const prevCand = hoveredCandidateIdx;
  let needRedraw = false;
  if (prefs.showHover) {
    const cellChanged = cell ? !(prev && prev.row === cell.row && prev.col === cell.col) : !!prev;
    if (cellChanged) {
      hoverCell = cell;
      needRedraw = true;
    }
  }
  const candIdx = findCandidateAtCell(cell);
  if (candIdx !== prevCand) {
    hoveredCandidateIdx = candIdx;
    needRedraw = true;
  }
  if (needRedraw) drawBoard();
}

function onBoardMouseLeave() {
  if (!hoverCell && hoveredCandidateIdx < 0) return;
  hoverCell = null;
  hoveredCandidateIdx = -1;
  drawBoard();
}

function onBoardClick(e) {
  if (!gameState || gameState.winner) return;
  const cell = eventToCell(e);
  if (!cell) return;
  const clearHover = !!(hoverCell && hoverCell.row === cell.row && hoverCell.col === cell.col);
  clearPlayerHintEval();
  hoveredCandidateIdx = -1;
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

