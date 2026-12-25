/**
 * 围棋游戏主逻辑
 */

const params = new URLSearchParams(location.search);
const roomId = parseInt(params.get('roomId')) || parseInt(sessionStorage.getItem('go_room_id'));

const BOARD_SIZE = 19;
const CELL_SIZE = 36;
const LOGICAL_SIZE = CELL_SIZE * (BOARD_SIZE + 1);
const GO_COORD_COLS = 'ABCDEFGHJKLMNOPQRST';

let socket;
let gameState = null;
let myColor = null;
let canvas, ctx;
let lastMove = null;
let roomJoined = false;
const disconnectCountdowns = {};
let aiHintPosition = null;
let aiCandidates = [];
let aiAnalysisEnabled = false;
let hoveredCandidate = null;
let lastScoreLead = null;
let analysisTimer = null;
let analysisInFlightMoveCount = null;
let analysisRequestedMoveCount = null;
let analysisResultMoveCount = null;
let lastBoardMoveCount = -1;
let lastEmptyNoticeMoveCount = null;
let moveNumbersCache = { key: '', grid: null };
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
    return { theme: 'kaya', showCoords: true, showHover: true, pieceStyle: 'wood', moveNumberMode: 'none' };
  }
  return BoardVisuals.getPrefs('go');
}

function currentBoardTheme() {
  const prefs = boardPrefs || getBoardPrefs();
  if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.getTheme === 'function') {
    return BoardVisuals.getTheme(prefs.theme);
  }
  return { id: 'kaya', from: '#e6c882', to: '#d8b263', line: '#3e2f1c', coord: '#5a452a', wood: true, grain: 0.045, grainColor: '#7a5a2c' };
}

window.addEventListener('DOMContentLoaded', () => {
  sessionStorage.removeItem('go_navigating_to_game');
  applyGoTheme();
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
  mountGoAnalysisControls();
  updateScoreLeadDisplay();
  canvas.addEventListener('mousemove', onBoardMouseMove);
  canvas.addEventListener('mouseleave', onBoardMouseLeave);
  if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.mountSettingsControl === 'function') {
    const styleHost = document.getElementById('boardStyleHost');
    if (styleHost) {
      BoardVisuals.mountSettingsControl(styleHost, {
        game: 'go',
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
    goGoHome();
  });

  document.getElementById('passBtn').addEventListener('click', () => {
    clearPlayerHintEval();
    clearAnalysisOverlay();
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
      resetAiAnalysisForNewGame();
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
    case 'chat':
      if (boardPanels) boardPanels.appendChat(msg);
      break;
    case 'chatError':
      (typeof showNotification === 'function' ? showNotification(msg.message || '发言失败', 'error') : (typeof window.showNotification === 'function' ? window.showNotification(msg.message || '发言失败', 'error') : null));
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
      handleAnalysisError(msg && msg.message);
      goShowNotification(msg.message, 'error');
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
    game: 'go',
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

function clearAnalysisTimer() {
  if (analysisTimer) {
    clearTimeout(analysisTimer);
    analysisTimer = null;
  }
}

function clearAnalysisOverlay() {
  clearAnalysisTimer();
  aiCandidates = [];
  hoveredCandidate = null;
  aiHintPosition = null;
  lastScoreLead = null;
  updateScoreLeadDisplay();
}

function updateAnalysisButton() {
  const btn = document.getElementById('aiAnalysisBtn');
  if (!btn) return;
  const busy = analysisInFlightMoveCount !== null;
  btn.textContent = busy ? 'AI 分析中...' : (aiAnalysisEnabled ? '关闭 AI 分析' : '开启 AI 分析');
  btn.setAttribute('aria-pressed', aiAnalysisEnabled ? 'true' : 'false');
  btn.classList.toggle('active', aiAnalysisEnabled);
  btn.title = aiAnalysisEnabled
    ? '持续分析：轮到你落子自动刷新 Top-K 候选点，悬停候选显示 PV 变化图'
    : '开启持续 AI 候选点分析（人机局/观战/终局可用）';
}

function resetAnalysisButton() {
  analysisInFlightMoveCount = null;
  updateAnalysisButton();
}

function resetAiAnalysisForNewGame() {
  aiAnalysisEnabled = false;
  clearAnalysisTimer();
  analysisInFlightMoveCount = null;
  analysisRequestedMoveCount = null;
  analysisResultMoveCount = null;
  aiCandidates = [];
  hoveredCandidate = null;
  lastEmptyNoticeMoveCount = null;
  lastScoreLead = null;
  updateScoreLeadDisplay();
  updateAnalysisButton();
}

function handleAnalysisError(message) {
  resetAnalysisButton();
  const text = String(message || '');
  if (aiAnalysisEnabled && /人人对局|实时候选点分析|未进入房间|房间不存在|对局未进行中/.test(text)) {
    aiAnalysisEnabled = false;
    clearAnalysisTimer();
    analysisRequestedMoveCount = null;
    analysisResultMoveCount = null;
    aiCandidates = [];
    hoveredCandidate = null;
    lastScoreLead = null;
    updateScoreLeadDisplay();
    updateAnalysisButton();
    drawBoard();
  }
}

function mountGoAnalysisControls() {
  const aiHintBtn = document.getElementById('aiHintBtn');
  const host = (aiHintBtn && aiHintBtn.parentNode) || document.querySelector('.top-bar');
  if (!host) return;
  if (!document.getElementById('aiAnalysisBtn')) {
    const analysisBtn = document.createElement('button');
    analysisBtn.id = 'aiAnalysisBtn';
    analysisBtn.type = 'button';
    analysisBtn.textContent = '开启 AI 分析';
    analysisBtn.title = '开启持续 AI 候选点分析（人机局/观战/终局可用）';
    analysisBtn.addEventListener('click', toggleAiAnalysis);
    if (aiHintBtn && aiHintBtn.nextSibling) host.insertBefore(analysisBtn, aiHintBtn.nextSibling);
    else host.appendChild(analysisBtn);
  }
  updateAnalysisButton();
}

function getGameMoveCount(state) {
  const s = state || gameState;
  return s && Array.isArray(s.moveHistory) ? s.moveHistory.length : 0;
}

function toggleAiAnalysis() {
  if (aiAnalysisEnabled) disableAiAnalysis();
  else enableAiAnalysis();
}

function enableAiAnalysis() {
  if (!gameState) {
    goShowNotification('对局尚未开始', 'error');
    updateAnalysisButton();
    return;
  }
  aiAnalysisEnabled = true;
  hoveredCandidate = null;
  analysisRequestedMoveCount = null;
  analysisResultMoveCount = null;
  updateAnalysisButton();
  const winner = Boolean(gameState.winner);
  if (!winner && !isSpectatingNow() && hasBotInGame() && !(myColor && gameState.currentColor === myColor)) {
    return;
  }
  scheduleAutoAnalysis(0);
}

function disableAiAnalysis() {
  aiAnalysisEnabled = false;
  clearAnalysisTimer();
  analysisInFlightMoveCount = null;
  analysisRequestedMoveCount = null;
  analysisResultMoveCount = null;
  aiCandidates = [];
  hoveredCandidate = null;
  lastScoreLead = null;
  updateScoreLeadDisplay();
  updateAnalysisButton();
  drawBoard();
}

function scheduleAutoAnalysis(delayMs, expectedMoveCount) {
  if (!aiAnalysisEnabled) return;
  clearAnalysisTimer();
  const run = () => {
    analysisTimer = null;
    if (!aiAnalysisEnabled) return;
    if (expectedMoveCount !== undefined && expectedMoveCount !== null && getGameMoveCount() !== expectedMoveCount) return;
    requestAnalysis();
  };
  if (delayMs > 0) analysisTimer = setTimeout(run, delayMs);
  else run();
}

function scheduleAutoAnalysisForState(state) {
  if (!aiAnalysisEnabled || !state || state.winner) return;
  const moveCount = getGameMoveCount(state);
  if (analysisInFlightMoveCount === moveCount || analysisResultMoveCount === moveCount || analysisRequestedMoveCount === moveCount) return;
  if (isSpectatingNow()) {
    scheduleAutoAnalysis(150, moveCount);
    return;
  }
  if (hasBotInGame()) {
    if (!myColor || state.currentColor !== myColor) return;
    scheduleAutoAnalysis(120, moveCount);
  }
}

function formatScoreLeadLabel(scoreLead) {
  if (typeof scoreLead !== 'number' || !Number.isFinite(scoreLead)) return '';
  if (scoreLead > 0) return `黑 +${scoreLead.toFixed(1)} 目`;
  if (scoreLead < 0) return `白 +${Math.abs(scoreLead).toFixed(1)} 目`;
  return '黑 0.0 目';
}

function formatSignedScoreLead(scoreLead) {
  if (typeof scoreLead !== 'number' || !Number.isFinite(scoreLead)) return '';
  if (scoreLead > 0) return `+${scoreLead.toFixed(1)}`;
  if (scoreLead < 0) return scoreLead.toFixed(1);
  return '0.0';
}

function updateScoreLeadDisplay() {
  const wrap = document.querySelector('.bp-eval-wrap');
  if (!wrap) return;
  let el = document.getElementById('goScoreLead');
  if (!el) {
    el = document.createElement('div');
    el.id = 'goScoreLead';
    el.className = 'bp-eval-text';
    el.setAttribute('aria-live', 'polite');
    wrap.appendChild(el);
  }
  const text = formatScoreLeadLabel(lastScoreLead);
  el.textContent = text;
  el.classList.toggle('hidden', !text);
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
  if (previewMove.row != null && previewMove.col != null && !previewMove.pass) {
    var x = CELL_SIZE + previewMove.col * CELL_SIZE;
    var y = CELL_SIZE + previewMove.row * CELL_SIZE;
    ctx.beginPath(); ctx.arc(x, y, CELL_SIZE * 0.5, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();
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
  const prevMoveCount = lastBoardMoveCount;
  const nextMoveCount = getGameMoveCount(state);
  const moveCountChanged = nextMoveCount !== prevMoveCount;
  const isNewRound = prevMoveCount > 0 && nextMoveCount < prevMoveCount;
  gameState = state;
  lastBoardMoveCount = nextMoveCount;
  aiHintPosition = null; // 清除 AI 提示
  if (moveCountChanged) {
    clearAnalysisTimer();
    analysisInFlightMoveCount = null;
    analysisRequestedMoveCount = null;
    analysisResultMoveCount = null;
    aiCandidates = [];
    hoveredCandidate = null;
    lastScoreLead = null;
    updateScoreLeadDisplay();
  }
  if (isNewRound) resetAiAnalysisForNewGame();
  if (state && state.winner) {
    clearAnalysisTimer();
    analysisInFlightMoveCount = null;
    aiCandidates = [];
    hoveredCandidate = null;
  }
  updateAnalysisButton();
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
      gameType: 'go',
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
  
  const turnText = gameState.currentColor === 1 ? '黑棋' : '白棋';
  el.textContent = `当前：${turnText}行棋`;
  
  // 仅 VIP 且轮到自己行棋时显示 AI 提示按钮
  if (aiBtn) {
    const isMyTurn = gameState.currentColor === myColor;
    aiBtn.classList.toggle('hidden', !(hasVip && isMyTurn));
  }
}

function drawBoard() {
  const theme = currentBoardTheme();
  const prefs = boardPrefs || getBoardPrefs();
  if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.drawBoardBackground === 'function') {
    BoardVisuals.drawBoardBackground(ctx, LOGICAL_SIZE, LOGICAL_SIZE, theme);
  } else {
    const bg = ctx.createLinearGradient(0, 0, LOGICAL_SIZE, LOGICAL_SIZE);
    bg.addColorStop(0, theme.from);
    bg.addColorStop(1, theme.to);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, LOGICAL_SIZE, LOGICAL_SIZE);
  }

  ctx.strokeStyle = theme.line;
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
  ctx.fillStyle = theme.line;
  for (const [r, c] of starPoints) {
    const x = CELL_SIZE + c * CELL_SIZE;
    const y = CELL_SIZE + r * CELL_SIZE;
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  // 坐标刻度（A-T 跳过 I；行 19-1）
  if (prefs.showCoords) {
    ctx.fillStyle = theme.coord;
    ctx.font = '11px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const pad = CELL_SIZE * 0.46;
    for (let i = 0; i < BOARD_SIZE; i++) {
      const p = CELL_SIZE + i * CELL_SIZE;
      ctx.fillText(GO_COORD_COLS[i], p, pad);
      ctx.fillText(GO_COORD_COLS[i], p, LOGICAL_SIZE - pad);
      const num = String(BOARD_SIZE - i);
      ctx.fillText(num, pad, p);
      ctx.fillText(num, LOGICAL_SIZE - pad, p);
    }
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

  // 手数显示（全局 BoardVisuals 偏好，黑子白字 / 白子黑字）
  drawMoveNumbers(prefs);

  // 悬停幽灵子
  drawGhostStone();

  // 绘制最后一手
  if (gameState && gameState.lastMove && !gameState.lastMove.pass) {
    drawLastMoveIndicator(gameState.lastMove, prefs);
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
  drawAiCandidates();
  drawHoveredPvVariation();
  drawPreviewOverlay();
}

function collectGoGroup(board, startR, startC, size) {
  const color = board[startR][startC];
  const visited = new Set();
  const stones = [];
  let liberties = 0;
  const libs = new Set();
  const stack = [[startR, startC]];
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  while (stack.length) {
    const [r, c] = stack.pop();
    const key = `${r},${c}`;
    if (visited.has(key)) continue;
    visited.add(key);
    stones.push([r, c]);
    for (let i = 0; i < 4; i++) {
      const nr = r + dirs[i][0];
      const nc = c + dirs[i][1];
      if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
      const v = board[nr][nc];
      if (v === 0) {
        libs.add(`${nr},${nc}`);
      } else if (v === color && !visited.has(`${nr},${nc}`)) {
        stack.push([nr, nc]);
      }
    }
  }
  liberties = libs.size;
  return { stones, liberties };
}

function getMoveNumbersGrid() {
  const hist = gameState && Array.isArray(gameState.moveHistory) ? gameState.moveHistory : [];
  if (!hist.length) return null;
  const last = hist[hist.length - 1] || {};
  const key = `${hist.length}:${last.row}:${last.col}:${last.color}:${last.pass ? 1 : 0}`;
  if (moveNumbersCache.key === key) return moveNumbersCache.grid;
  const board = Array.from({ length: BOARD_SIZE }, () => new Array(BOARD_SIZE).fill(0));
  const numbers = Array.from({ length: BOARD_SIZE }, () => new Array(BOARD_SIZE).fill(0));
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  for (let idx = 0; idx < hist.length; idx++) {
    const mv = hist[idx];
    if (!mv || mv.pass) continue;
    const row = Number(mv.row);
    const col = Number(mv.col);
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) continue;
    let color = Number(mv.color);
    if (color !== 1 && color !== 2) color = idx % 2 === 0 ? 1 : 2;
    board[row][col] = color;
    numbers[row][col] = idx + 1;
    const opp = color === 1 ? 2 : 1;
    for (let i = 0; i < 4; i++) {
      const nr = row + dirs[i][0];
      const nc = col + dirs[i][1];
      if (nr < 0 || nr >= BOARD_SIZE || nc < 0 || nc >= BOARD_SIZE) continue;
      if (board[nr][nc] === opp) {
        const g = collectGoGroup(board, nr, nc, BOARD_SIZE);
        if (g.liberties === 0) {
          g.stones.forEach(([sr, sc]) => { board[sr][sc] = 0; numbers[sr][sc] = 0; });
        }
      }
    }
    const selfG = collectGoGroup(board, row, col, BOARD_SIZE);
    if (selfG.liberties === 0) {
      selfG.stones.forEach(([sr, sc]) => { board[sr][sc] = 0; numbers[sr][sc] = 0; });
    }
  }
  moveNumbersCache = { key, grid: numbers };
  return numbers;
}

function shouldShowStoneNumber(num, prefs) {
  const p = prefs || boardPrefs || getBoardPrefs();
  const mode = p && p.moveNumberMode ? p.moveNumberMode : 'none';
  if (mode === 'none') return false;
  const hist = gameState && Array.isArray(gameState.moveHistory) ? gameState.moveHistory : [];
  if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.shouldShowMoveNumber === 'function') {
    return BoardVisuals.shouldShowMoveNumber(num, hist.length, mode);
  }
  return false;
}

function drawMoveNumbers(prefs) {
  const p = prefs || boardPrefs || getBoardPrefs();
  const mode = p && p.moveNumberMode ? p.moveNumberMode : 'none';
  if (mode === 'none' || !gameState || !gameState.board) return;
  if (typeof BoardVisuals === 'undefined' || !BoardVisuals || typeof BoardVisuals.drawMoveNumber !== 'function') return;
  const nums = getMoveNumbersGrid();
  if (!nums) return;
  const radius = CELL_SIZE * 0.42;
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const num = nums[r][c];
      const color = gameState.board[r] ? gameState.board[r][c] : 0;
      if (num > 0 && color && shouldShowStoneNumber(num, p)) {
        BoardVisuals.drawMoveNumber(ctx, CELL_SIZE + c * CELL_SIZE, CELL_SIZE + r * CELL_SIZE, num, color, radius);
      }
    }
  }
}

function drawHoveredPvVariation() {
  if (!aiAnalysisEnabled || !hoveredCandidate || !aiCandidates.length || !gameState || gameState.winner) return;
  const cand = aiCandidates[hoveredCandidate.index];
  if (!cand || !Array.isArray(cand.pv) || !cand.pv.length) return;
  if (typeof BoardVisuals === 'undefined' || !BoardVisuals || typeof BoardVisuals.drawPvVariation !== 'function') return;
  BoardVisuals.drawPvVariation(
    ctx,
    cand.pv,
    gameState.currentColor === 2 ? 2 : 1,
    (row, col) => ({ x: CELL_SIZE + col * CELL_SIZE, y: CELL_SIZE + row * CELL_SIZE }),
    CELL_SIZE * 0.4,
    gameState.board
  );
}

function drawAiCandidates() {
  if (!aiAnalysisEnabled || !aiCandidates.length || !gameState || gameState.winner) return;
  const palette = [
    { stroke: 'rgba(16, 185, 129, 0.95)', fill: 'rgba(16, 185, 129, 0.22)' },
    { stroke: 'rgba(59, 130, 246, 0.95)', fill: 'rgba(59, 130, 246, 0.20)' },
    { stroke: 'rgba(245, 158, 11, 0.95)', fill: 'rgba(245, 158, 11, 0.20)' },
    { stroke: 'rgba(156, 163, 175, 0.95)', fill: 'rgba(156, 163, 175, 0.20)' }
  ];
  const radius = CELL_SIZE * 0.44;
  const board = gameState.board;
  for (let i = 0; i < aiCandidates.length; i++) {
    const cand = aiCandidates[i];
    if (!cand) continue;
    const row = Number(cand.row);
    const col = Number(cand.col);
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) continue;
    if (board && board[row] && board[row][col] !== 0) continue;
    const x = CELL_SIZE + col * CELL_SIZE;
    const y = CELL_SIZE + row * CELL_SIZE;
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
    const hasScore = typeof cand.scoreLead === 'number' && Number.isFinite(cand.scoreLead);
    const wrText = hasWr ? `${Math.round(cand.winratePct)}%` : '';
    const scText = hasScore ? formatSignedScoreLead(cand.scoreLead) : '';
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

function drawCandidateText(text, x, y, size) {
  ctx.font = `bold ${size}px "Microsoft YaHei", "PingFang SC", sans-serif`;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.68)';
  ctx.lineWidth = Math.max(2, size * 0.26);
  ctx.strokeText(text, x, y);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, x, y);
}

function drawStone(row, col, color, alpha) {
  const x = CELL_SIZE + col * CELL_SIZE;
  const y = CELL_SIZE + row * CELL_SIZE;
  const radius = CELL_SIZE * 0.42;

  ctx.save();
  if (alpha !== undefined) ctx.globalAlpha = alpha;
  // 阴影
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath();
  ctx.arc(x + 2, y + 2, radius, 0, Math.PI * 2);
  ctx.fill();

  // 棋子
  const grad = ctx.createRadialGradient(x - radius * 0.36, y - radius * 0.4, radius * 0.1, x, y, radius);
  if (color === 1) {
    grad.addColorStop(0, '#5c6066');
    grad.addColorStop(0.55, '#23262b');
    grad.addColorStop(1, '#0a0b0d');
  } else {
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.6, '#f2f2ef');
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
  if (!prefs.showHover || !gameState || gameState.winner) return;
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
  const col = Math.round((x - CELL_SIZE) / CELL_SIZE);
  const row = Math.round((y - CELL_SIZE) / CELL_SIZE);
  if (row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) return null;
  return { row, col };
}

function findCandidateAtCell(cell) {
  if (!cell || !aiCandidates.length || !gameState || !gameState.board) return -1;
  for (let i = 0; i < aiCandidates.length; i++) {
    const c = aiCandidates[i];
    if (!c || c.row !== cell.row || c.col !== cell.col) continue;
    if (gameState.board[c.row] && gameState.board[c.row][c.col] !== 0) continue;
    return i;
  }
  return -1;
}

function onBoardMouseMove(e) {
  const prefs = boardPrefs || getBoardPrefs();
  const cell = eventToCell(e);
  const prev = hoverCell;
  const prevCand = hoveredCandidate;
  let needRedraw = false;
  if (prefs.showHover) {
    const cellChanged = cell ? !(prev && prev.row === cell.row && prev.col === cell.col) : !!prev;
    if (cellChanged) {
      hoverCell = cell;
      needRedraw = true;
    }
  }
  const candIdx = findCandidateAtCell(cell);
  const nextCand = candIdx >= 0 ? { index: candIdx, row: cell.row, col: cell.col } : null;
  const candChanged = (!!prevCand !== !!nextCand) || (prevCand && nextCand && (prevCand.row !== nextCand.row || prevCand.col !== nextCand.col || prevCand.index !== nextCand.index));
  if (candChanged) {
    hoveredCandidate = nextCand;
    needRedraw = true;
  }
  if (needRedraw) drawBoard();
}

function onBoardMouseLeave() {
  if (!hoverCell && !hoveredCandidate) return;
  hoverCell = null;
  hoveredCandidate = null;
  drawBoard();
}

function drawLastMoveIndicator(move, prefs) {
  const x = CELL_SIZE + move.col * CELL_SIZE;
  const y = CELL_SIZE + move.row * CELL_SIZE;
  const theme = currentBoardTheme();
  const onWhite = !!(gameState && gameState.board && gameState.board[move.row] && gameState.board[move.row][move.col] === 2);
  // 墨玉深色盘且标记在白子上用深色环，其余用亮色环，保证清晰
  const color = (theme.id === 'ink' && onWhite) ? '#1e242b' : (theme.id === 'ink' ? '#f0f3f6' : '#c62828');
  const nums = getMoveNumbersGrid();
  const num = nums && nums[move.row] ? nums[move.row][move.col] : 0;
  if (num > 0 && shouldShowStoneNumber(num, prefs)) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, CELL_SIZE * 0.46, 0, Math.PI * 2);
    ctx.stroke();
    return;
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(x, y, CELL_SIZE * 0.25, 0, Math.PI * 2);
  ctx.stroke();
  if (theme.id === 'ink') {
    // 中心小圆点补强对比：白子用深色、黑子用亮色
    ctx.fillStyle = onWhite ? '#1e242b' : '#f0f3f6';
    ctx.beginPath();
    ctx.arc(x, y, CELL_SIZE * 0.08, 0, Math.PI * 2);
    ctx.fill();
  }
}

function onBoardClick(e) {
  if (!gameState || gameState.winner) return;
  
  console.log('[go] 点击棋盘 - myColor:', myColor, 'currentColor:', gameState.currentColor, 'playerName:', getGoPlayerName());
  
  if (myColor !== gameState.currentColor) {
    goShowNotification('还没轮到你', 'error');
    return;
  }

  const cell = eventToCell(e);
  if (!cell) return;

  clearPlayerHintEval();
  clearAnalysisOverlay();
  socket.send('placeStone', { row: cell.row, col: cell.col });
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

function requestAnalysis() {
  if (!aiAnalysisEnabled) return;
  const moveCount = getGameMoveCount();
  if (analysisInFlightMoveCount === moveCount || analysisResultMoveCount === moveCount || analysisRequestedMoveCount === moveCount) return;
  if (!socket) {
    analysisInFlightMoveCount = null;
    updateAnalysisButton();
    goShowNotification('连接已断开，请稍后重试', 'error');
    return;
  }
  const ok = socket.send('requestAnalysis', {});
  if (!ok) {
    analysisInFlightMoveCount = null;
    aiAnalysisEnabled = false;
    updateAnalysisButton();
    goShowNotification('连接已断开，请稍后重试', 'error');
    return;
  }
  analysisInFlightMoveCount = moveCount;
  analysisRequestedMoveCount = moveCount;
  updateAnalysisButton();
}

function handleAiAnalysis(msg) {
  analysisInFlightMoveCount = null;
  updateAnalysisButton();
  if (!aiAnalysisEnabled) return;
  const currentMoveCount = getGameMoveCount();
  const msgMoveCount = msg && msg.moveCount != null && Number.isFinite(Number(msg.moveCount))
    ? Number(msg.moveCount)
    : currentMoveCount;
  if (msgMoveCount !== currentMoveCount) return;
  if (boardPanels && typeof boardPanels.updateEval === 'function') {
    const wr = msg && typeof msg.evalWinrate === 'number' && Number.isFinite(msg.evalWinrate) ? msg.evalWinrate : null;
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
    gtp: typeof c.gtp === 'string' ? c.gtp : '',
    winratePct: typeof c.winratePct === 'number' && Number.isFinite(c.winratePct) ? c.winratePct : null,
    scoreLead: typeof c.scoreLead === 'number' && Number.isFinite(c.scoreLead) ? c.scoreLead : null,
    pv: Array.isArray(c.pv) ? c.pv.filter((s) => typeof s === 'string') : []
  }));
  hoveredCandidate = null;
  lastScoreLead = msg && typeof msg.scoreLead === 'number' && Number.isFinite(msg.scoreLead) ? msg.scoreLead : null;
  updateScoreLeadDisplay();
  analysisResultMoveCount = msgMoveCount;
  drawBoard();
  if (!aiCandidates.length && lastEmptyNoticeMoveCount !== msgMoveCount) {
    lastEmptyNoticeMoveCount = msgMoveCount;
    goShowNotification('引擎暂不可用或暂无候选点', 'info', 3000);
  }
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
  if (typeof msg.evalWinrate === 'number' && Number.isFinite(msg.evalWinrate)) {
    message += ' · AI 评估：黑 ' + Math.round(Math.max(0, Math.min(100, msg.evalWinrate))) + '%';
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

