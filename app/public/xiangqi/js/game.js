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
      resetAiAnalysisForNewGame();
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
      handleAnalysisError(msg && msg.message);
      xqShowNotification(msg.message, 'error');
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
    ? '持续分析：轮到你走棋自动刷新 Top-3 候选着法，悬停候选显示变化箭头'
    : '开启持续 AI 候选着法分析（人机局/观战可用）';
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
    text = BoardVisuals.formatEngineScore(lastEngineScore, '红', '黑');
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
    xqShowNotification('对局尚未开始', 'error');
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
    xqShowNotification('连接已断开，请稍后重试', 'error');
    return;
  }
  const ok = socket.send('requestAnalysis', {});
  if (!ok) {
    analysisInFlightMoveCount = null;
    aiAnalysisEnabled = false;
    updateAiAnalysisButton();
    xqShowNotification('连接已断开，请稍后重试', 'error');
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

function normalizeXiangqiPoint(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const row = Number(raw.row);
  const col = Number(raw.col);
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= BOARD_ROWS || col < 0 || col >= BOARD_COLS) return null;
  return { row, col };
}

function normalizeXiangqiPv(rawPv, fallbackFrom, fallbackTo) {
  const out = [];
  if (Array.isArray(rawPv)) {
    for (let i = 0; i < rawPv.length && out.length < 6; i++) {
      const m = rawPv[i];
      if (!m || typeof m !== 'object') continue;
      const from = normalizeXiangqiPoint(m.from || { row: m.fromRow, col: m.fromCol });
      const to = normalizeXiangqiPoint(m.to || { row: m.toRow, col: m.toCol });
      if (!from || !to) continue;
      out.push({ from, to, uci: typeof m.uci === 'string' ? m.uci : '' });
    }
  }
  if (!out.length && fallbackFrom && fallbackTo) {
    out.push({ from: fallbackFrom, to: fallbackTo, uci: '' });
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
  aiCandidates = [];
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (!c) continue;
    const from = normalizeXiangqiPoint(c.from);
    const to = normalizeXiangqiPoint(c.to);
    if (!from || !to) continue;
    aiCandidates.push({
      from,
      to,
      uci: typeof c.uci === 'string' ? c.uci : '',
      winratePct: typeof c.winratePct === 'number' && Number.isFinite(c.winratePct) ? c.winratePct : null,
      score: normalizeEngineScore(c.score),
      pv: normalizeXiangqiPv(c.pv, from, to)
    });
  }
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
  const prevMoveCount = lastBoardMoveCount;
  const nextMoveCount = getGameMoveCount(state);
  const moveCountChanged = nextMoveCount !== prevMoveCount;
  gameState = state;
  lastBoardMoveCount = nextMoveCount;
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
      gameType: 'xiangqi',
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
  drawAiCandidates();
  drawHoveredPvVariation();
  drawPreviewOverlay();
}

function cellPoint(row, col) {
  return { x: CELL_SIZE + col * CELL_SIZE, y: CELL_SIZE + row * CELL_SIZE };
}

function formatXqBadge(cand) {
  if (cand && cand.score && cand.score.type === 'mate' && Number.isFinite(Number(cand.score.value))) {
    return `杀${Math.abs(Number(cand.score.value))}`;
  }
  if (cand && typeof cand.winratePct === 'number' && Number.isFinite(cand.winratePct)) {
    return `${Math.round(cand.winratePct)}%`;
  }
  if (cand && cand.score && cand.score.type === 'cp' && Number.isFinite(Number(cand.score.value))) {
    const pawn = Number(cand.score.value) / 100;
    return `${pawn >= 0 ? '+' : '-'}${Math.abs(pawn).toFixed(1)}`;
  }
  return '';
}

function drawAiCandidates() {
  if (!aiAnalysisEnabled || !aiCandidates.length || !gameState || gameState.winner) return;
  if (hoveredCandidateIdx >= 0 && aiCandidates[hoveredCandidateIdx]) return;
  if (typeof BoardVisuals === 'undefined' || !BoardVisuals || typeof BoardVisuals.drawXiangqiArrow !== 'function') return;
  const palette = [
    { color: '#22c55e', lineWidth: 7 },
    { color: '#3b82f6', lineWidth: 5 },
    { color: '#f97316', lineWidth: 4.5 }
  ];
  for (let i = 0; i < aiCandidates.length; i++) {
    const cand = aiCandidates[i];
    if (!cand || !cand.from || !cand.to) continue;
    const from = normalizeXiangqiPoint(cand.from);
    const to = normalizeXiangqiPoint(cand.to);
    if (!from || !to) continue;
    const colors = palette[Math.min(i, palette.length - 1)];
    BoardVisuals.drawXiangqiArrow(
      ctx,
      cellPoint(from.row, from.col),
      cellPoint(to.row, to.col),
      {
        color: colors.color,
        lineWidth: colors.lineWidth,
        alpha: 0.78,
        badgeText: formatXqBadge(cand),
        headLen: 14
      }
    );
  }
}

function drawHoveredPvVariation() {
  if (!aiAnalysisEnabled || hoveredCandidateIdx < 0 || !aiCandidates.length || !gameState || gameState.winner) return;
  const cand = aiCandidates[hoveredCandidateIdx];
  if (!cand) return;
  let pv = normalizeXiangqiPv(cand.pv);
  if (!pv.length && cand.from && cand.to) {
    const from = normalizeXiangqiPoint(cand.from);
    const to = normalizeXiangqiPoint(cand.to);
    if (from && to) pv = [{ from, to, uci: cand.uci || '' }];
  }
  if (!pv.length) return;
  if (typeof BoardVisuals === 'undefined' || !BoardVisuals || typeof BoardVisuals.drawXiangqiArrow !== 'function') return;
  const startSide = gameState.currentColor === 2 ? 2 : 1;
  const maxMoves = Math.min(6, pv.length);
  for (let i = 0; i < maxMoves; i++) {
    const m = pv[i];
    if (!m || !m.from || !m.to) continue;
    const side = i % 2 === 0 ? startSide : (startSide === 1 ? 2 : 1);
    const color = side === 1 ? '#ef4444' : '#38bdf8';
    BoardVisuals.drawXiangqiArrow(
      ctx,
      cellPoint(m.from.row, m.from.col),
      cellPoint(m.to.row, m.to.col),
      {
        color: color,
        lineWidth: 4,
        alpha: 0.72,
        badgeText: String(i + 1),
        headLen: 12
      }
    );
  }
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

function eventToLogicalPoint(e) {
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  return {
    x: (e.clientX - rect.left) * (LOGICAL_W / rect.width),
    y: (e.clientY - rect.top) * (LOGICAL_H / rect.height)
  };
}

function findCandidateAtPoint(pt) {
  if (!pt || !aiAnalysisEnabled || !aiCandidates.length) return -1;
  const threshold = CELL_SIZE * 0.45;
  for (let i = 0; i < aiCandidates.length; i++) {
    const c = aiCandidates[i];
    if (!c || !c.from || !c.to) continue;
    const from = normalizeXiangqiPoint(c.from);
    const to = normalizeXiangqiPoint(c.to);
    if (!from || !to) continue;
    const fp = cellPoint(from.row, from.col);
    const tp = cellPoint(to.row, to.col);
    const df = Math.hypot(pt.x - fp.x, pt.y - fp.y);
    const dt = Math.hypot(pt.x - tp.x, pt.y - tp.y);
    if (df < threshold || dt < threshold) return i;
  }
  return -1;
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
  const candIdx = findCandidateAtPoint(eventToLogicalPoint(e));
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
  hoveredCandidateIdx = -1;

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
