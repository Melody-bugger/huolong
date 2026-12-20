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

function applyAnimSpeed(mode) {
  hlAnimSpeed = (mode === 'fast' || mode === 'off') ? mode : 'normal';
  if (document.body) document.body.setAttribute('data-anim-speed', hlAnimSpeed);
}

function setAnimSpeed(mode) {
  applyAnimSpeed(mode);
  try { localStorage.setItem(ANIM_SPEED_STORAGE_KEY, hlAnimSpeed); } catch (_) {}
  syncGameSettingsUI();
}

function isReducedMotionPref() {
  if (hlAnimSpeed === 'off') return true;
  try {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (_) {
    return false;
  }
}

function setInGameSound(enabled) {
  try {
    if (typeof SoundFX !== 'undefined' && SoundFX && typeof SoundFX.setMuted === 'function') {
      SoundFX.setMuted(!enabled);
    } else if (typeof SoundFX !== 'undefined' && SoundFX && typeof SoundFX.setEnabled === 'function') {
      SoundFX.setEnabled(!!enabled);
    }
    const btn = document.getElementById('soundToggleBtn');
    if (btn) {
      btn.classList.toggle('sound-muted', !enabled);
      btn.textContent = enabled ? '🔊 音效' : '🔇 静音';
    }
  } catch (_) {}
  syncGameSettingsUI();
}

async function setInGameTheme(mode) {
  try {
    if (typeof applySiteTheme === 'function') applySiteTheme(mode);
    const u = typeof getSiteUser === 'function' ? getSiteUser() : null;
    if (u) { u.theme = mode; if (typeof setSiteUser === 'function') setSiteUser(u); }
    await authFetch('/api/huolong/theme', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode })
    });
  } catch (_) {}
  syncGameSettingsUI();
}

async function setInGameCardStyle(mode) {
  try {
    if (typeof applyCardStyleMode === 'function') applyCardStyleMode(mode);
    const u = typeof getSiteUser === 'function' ? getSiteUser() : null;
    if (u) { u.cardStyle = mode; if (typeof setSiteUser === 'function') setSiteUser(u); }
    renderHand({ preserveSelected: true });
    await authFetch('/api/huolong/cardStyle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode })
    });
  } catch (_) {}
  syncGameSettingsUI();
}

function syncGameSettingsUI() {
  const muted = !!(typeof SoundFX !== 'undefined' && SoundFX && ((typeof SoundFX.isMuted === 'function' && SoundFX.isMuted()) || (typeof SoundFX.isEnabled === 'function' && !SoundFX.isEnabled())));
  const onBtn = document.getElementById('gsSoundOnBtn');
  const offBtn = document.getElementById('gsSoundOffBtn');
  if (onBtn) onBtn.classList.toggle('active', !muted);
  if (offBtn) offBtn.classList.toggle('active', muted);
  document.querySelectorAll('[data-gs-anim]').forEach(el => el.classList.toggle('active', el.dataset.gsAnim === hlAnimSpeed));
  document.querySelectorAll('[data-gs-sort]').forEach(el => el.classList.toggle('active', el.dataset.gsSort === handSortMode));
  const curTheme = (document.body && document.body.getAttribute('data-theme')) || 'dark';
  document.querySelectorAll('[data-gs-theme]').forEach(el => el.classList.toggle('active', el.dataset.gsTheme === curTheme));
  const curStyle = (typeof getCurrentCardStyleMode === 'function') ? getCurrentCardStyleMode() : 'classic';
  document.querySelectorAll('[data-gs-style]').forEach(el => el.classList.toggle('active', el.dataset.gsStyle === curStyle));
}

function openGameSettingsPanel() {
  syncGameSettingsUI();
  const ov = document.getElementById('gameSettingsOverlay');
  if (ov) ov.classList.add('show');
}

function closeGameSettingsPanel() {
  const ov = document.getElementById('gameSettingsOverlay');
  if (ov) ov.classList.remove('show');
}

function updateSortModeUI() {
  const btn = document.getElementById('sortHandBtn');
  if (btn) {
    btn.textContent = HAND_SORT_LABELS[handSortMode] || HAND_SORT_LABELS.suit;
  }
  const menu = document.getElementById('sortModeMenu');
  if (menu) {
    menu.querySelectorAll('.sort-mode-item').forEach(el => {
      el.classList.toggle('selected', el.dataset.sortMode === handSortMode);
    });
  }
}

function closeSortModeMenu() {
  const menu = document.getElementById('sortModeMenu');
  if (menu) menu.classList.remove('show');
  const btn = document.getElementById('sortHandBtn');
  if (btn) btn.classList.remove('active');
}

function setHandSortMode(mode, opts = {}) {
  const next = HAND_SORT_ORDER.includes(mode) ? mode : 'suit';
  handSortMode = next;
  try { localStorage.setItem(HAND_SORT_STORAGE_KEY, next); } catch (_) {}
  updateSortModeUI();
  closeSortModeMenu();
  if (opts.rerender !== false) {
    renderHand({ animate: opts.animate !== false, preserveSelected: true });
  }
  if (opts.notify !== false) {
    const names = { suit: '按花色分组', power: '按牌力降序', type: '按牌型聚拢' };
    showNotification(`已切换理牌：${names[next]}`, 'info', 1400);
  }
}

function initSortModeControls() {
  const wrap = document.getElementById('sortModeWrap');
  const btn = document.getElementById('sortHandBtn');
  const menu = document.getElementById('sortModeMenu');
  if (!btn || !menu || btn.dataset.inited) return;
  btn.dataset.inited = '1';
  updateSortModeUI();

  let longPressTimer = null;
  let longPressOpened = false;

  const openMenu = () => {
    menu.classList.add('show');
    btn.classList.add('active');
  };

  btn.addEventListener('pointerdown', () => {
    longPressOpened = false;
    if (longPressTimer) clearTimeout(longPressTimer);
    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      longPressOpened = true;
      openMenu();
    }, 450);
  });
  const clearPress = () => {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  };
  btn.addEventListener('pointerup', clearPress);
  btn.addEventListener('pointerleave', clearPress);
  btn.addEventListener('pointercancel', clearPress);

  btn.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (menu.classList.contains('show')) closeSortModeMenu();
    else openMenu();
  });

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (longPressOpened) {
      longPressOpened = false;
      return;
    }
    const curIdx = HAND_SORT_ORDER.indexOf(handSortMode);
    const nextMode = HAND_SORT_ORDER[(curIdx + 1) % HAND_SORT_ORDER.length];
    setHandSortMode(nextMode, { animate: true, notify: true });
    playSoundFx('playCardSelect');
  });

  menu.querySelectorAll('.sort-mode-item').forEach(item => {
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      setHandSortMode(item.dataset.sortMode, { animate: true, notify: true });
      playSoundFx('playCardSelect');
    });
  });

  document.addEventListener('click', (e) => {
    if (wrap && !wrap.contains(e.target)) {
      closeSortModeMenu();
    }
  });
}

// 手牌统一 Pointer Events 拖拽/滑动连选状态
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

function clearHandDragPreview() {
  const container = document.getElementById('handCards');
  if (container) {
    container.querySelectorAll('.card.drag-preview').forEach(el => el.classList.remove('drag-preview'));
  }
}

function resetHandDragState() {
  clearHandDragPreview();
  handDragState.active = false;
  handDragState.pointerId = null;
  handDragState.startIdx = -1;
  handDragState.curIdx = -1;
  handDragState.isDragging = false;
  handDragState.mode = null;
}

function getHandCardElements() {
  const container = document.getElementById('handCards');
  return container ? Array.from(container.querySelectorAll('.card')) : [];
}

function updateHandDragPreviewRange(startIdx, curIdx) {
  const cards = getHandCardElements();
  const minIdx = Math.min(startIdx, curIdx);
  const maxIdx = Math.max(startIdx, curIdx);
  for (let i = 0; i < cards.length; i++) {
    cards[i].classList.toggle('drag-preview', i >= minIdx && i <= maxIdx);
  }
}

function initHandPointerSelection() {
  const container = document.getElementById('handCards');
  if (!container || container.dataset.pointerSelectionInited) return;
  container.dataset.pointerSelectionInited = '1';

  container.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) { resetHandDragState(); return; }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (handDragState.active) return;

    const cardEl = e.target && e.target.closest ? e.target.closest('.card') : null;
    if (!cardEl || !container.contains(cardEl)) return;

    const isBuryMode = gameState.phase === 'burying' && gameState.myIndex === gameState.bankerIndex;
    const isPlayMode = gameState.phase === 'playing';
    if (!isBuryMode && !isPlayMode) return;

    const idx = parseInt(cardEl.dataset.cardIdx, 10);
    const cardId = cardEl.dataset.cardId;
    if (!Number.isFinite(idx) || idx < 0 || !cardId) return;

    const currentlySelected = isBuryMode
      ? burySelectedIds.has(cardId)
      : gameState.selectedCardIds.has(cardId);

    handDragState.active = true;
    handDragState.pointerId = e.pointerId;
    handDragState.startIdx = idx;
    handDragState.curIdx = idx;
    handDragState.startX = e.clientX;
    handDragState.startY = e.clientY;
    handDragState.isDragging = false;
    handDragState.targetSelect = !currentlySelected;
    handDragState.mode = isBuryMode ? 'bury' : 'play';

    updateHandDragPreviewRange(idx, idx);
  });

  window.addEventListener('pointermove', (e) => {
    if (!handDragState.active || e.pointerId !== handDragState.pointerId) return;

    const hitEl = document.elementFromPoint(e.clientX, e.clientY);
    const cardEl = hitEl && hitEl.closest ? hitEl.closest('#handCards .card') : null;
    const hitIdx = cardEl ? parseInt(cardEl.dataset.cardIdx, 10) : -1;

    if (!handDragState.isDragging) {
      const dx = Math.abs(e.clientX - handDragState.startX);
      if (dx >= 8 || (Number.isFinite(hitIdx) && hitIdx >= 0 && hitIdx !== handDragState.startIdx)) {
        handDragState.isDragging = true;
      }
    }

    if (handDragState.isDragging && Number.isFinite(hitIdx) && hitIdx >= 0 && hitIdx !== handDragState.curIdx) {
      handDragState.curIdx = hitIdx;
      updateHandDragPreviewRange(handDragState.startIdx, handDragState.curIdx);
    }
  }, { passive: true });

  const finishDrag = (e, cancelled) => {
    if (!handDragState.active || e.pointerId !== handDragState.pointerId) return;
    const { startIdx, curIdx, isDragging, targetSelect, mode } = handDragState;
    resetHandDragState();
    if (cancelled) return;

    const cards = getHandCardElements();
    if (!cards.length) return;
    const minIdx = isDragging ? Math.max(0, Math.min(startIdx, curIdx)) : startIdx;
    const maxIdx = isDragging ? Math.min(cards.length - 1, Math.max(startIdx, curIdx)) : startIdx;
    if (minIdx < 0 || maxIdx >= cards.length) return;

    let changed = false;
    let truncatedBury = false;

    if (mode === 'bury' && gameState.phase === 'burying' && gameState.myIndex === gameState.bankerIndex) {
      for (let i = minIdx; i <= maxIdx; i++) {
        const el = cards[i];
        const cid = el.dataset.cardId;
        if (!cid) continue;
        if (targetSelect) {
          if (!burySelectedIds.has(cid)) {
            if (burySelectedIds.size >= 6) {
              truncatedBury = true;
              break;
            }
            burySelectedIds.add(cid);
            el.classList.add('selected');
            changed = true;
          }
        } else if (burySelectedIds.has(cid)) {
          burySelectedIds.delete(cid);
          el.classList.remove('selected');
          changed = true;
        }
      }
      updateBuryCount();
      if (truncatedBury) {
        showNotification('最多选择 6 张底牌，已自动截断', 'info', 1800);
      }
    } else if (mode === 'play' && gameState.phase === 'playing') {
      for (let i = minIdx; i <= maxIdx; i++) {
        const el = cards[i];
        const cid = el.dataset.cardId;
        if (!cid) continue;
        if (targetSelect) {
          if (!gameState.selectedCardIds.has(cid)) {
            gameState.selectedCardIds.add(cid);
            el.classList.add('selected');
            changed = true;
          }
        } else if (gameState.selectedCardIds.has(cid)) {
          gameState.selectedCardIds.delete(cid);
          el.classList.remove('selected');
          changed = true;
        }
      }
      updatePlayButton();
    }

    if (changed) {
      playSoundFx('playCardSelect');
    }
  };

  window.addEventListener('pointerup', (e) => finishDrag(e, false));
  window.addEventListener('pointercancel', (e) => finishDrag(e, true));
}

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

function showBottomPeek(msg) {
  const box = document.getElementById('bottomPeek');
  const area = document.getElementById('bottomPeekCards');
  const tip = document.getElementById('bottomPeekTip');
  if (!box || !area) return;
  const cards = (msg && msg.cards) || [];
  const duration = (msg && msg.durationMs) || 10000;

  area.innerHTML = '';
  cards.forEach(c => {
    const el = createCardEl(c, { trumpSuit: gameState.trumpSuit, currentLevel: gameState.currentLevel });
    el.style.pointerEvents = 'none';
    el.style.cursor = 'default';
    area.appendChild(el);
  });

  let remain = Math.max(0, Math.round(duration / 1000));
  if (tip) tip.textContent = `${remain} 秒后自动隐藏`;

  box.classList.add('show');
  if (bottomPeekTimer) clearInterval(bottomPeekTimer);
  bottomPeekTimer = setInterval(() => {
    remain -= 1;
    if (tip) tip.textContent = `${Math.max(0, remain)} 秒后自动隐藏`;
    if (remain <= 0) {
      hideBottomPeek();
    }
  }, 1000);
}

function hideBottomPeek() {
  const box = document.getElementById('bottomPeek');
  if (box) box.classList.remove('show');
  if (bottomPeekTimer) {
    clearInterval(bottomPeekTimer);
    bottomPeekTimer = null;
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

function renderHand(opts = {}) {
  resetHandDragState();
  const container = document.getElementById('handCards');
  if (!container) return;

  const preserveSelected = !!opts.preserveSelected;
  const shouldAnimate = !!opts.animate && !isReducedMotionPref();
  const prevRects = shouldAnimate ? new Map() : null;
  if (prevRects) {
    container.querySelectorAll('.card').forEach(el => {
      if (el.dataset.cardId) prevRects.set(el.dataset.cardId, el.getBoundingClientRect());
    });
  }

  const prevSelected = preserveSelected ? new Set(gameState.selectedCardIds) : new Set();
  container.innerHTML = '';
  const validHandIds = new Set((gameState.myHand || []).map(c => c && c.id));
  gameState.selectedCardIds = new Set();
  if (preserveSelected) {
    prevSelected.forEach(id => {
      if (validHandIds.has(id)) gameState.selectedCardIds.add(id);
    });
  }

  const sorted = sortHand(gameState.myHand);
  const groupCounts = new Map();
  if (handSortMode === 'type') {
    sorted.forEach(c => {
      const k = `${isMain(c) ? '__main__' : c.suit}|${c.value}`;
      groupCounts.set(k, (groupCounts.get(k) || 0) + 1);
    });
  }

  let lastGroup = null;
  const newCardEls = [];
  sorted.forEach((card, idx) => {
    let group;
    if (handSortMode === 'power') {
      group = isMain(card) ? '__main__' : '__off__';
    } else if (handSortMode === 'type') {
      const cnt = groupCounts.get(`${isMain(card) ? '__main__' : card.suit}|${card.value}`) || 1;
      group = cnt >= 3 ? 'g3' : (cnt === 2 ? 'g2' : 'g1');
    } else {
      group = isMain(card) ? '__main__' : card.suit;
    }

    // 分组切换时加间隔
    if (lastGroup !== null && group !== lastGroup) {
      const spacer = document.createElement('div');
      spacer.className = 'hand-spacer';
      container.appendChild(spacer);
    }
    lastGroup = group;

    const el = createCardEl(card, {
      trumpSuit: gameState.trumpSuit,
      currentLevel: gameState.currentLevel
    });
    el.dataset.cardId = card.id;
    el.dataset.cardIdx = String(idx);
    el.draggable = false;

    // 保证越靠右的牌层级越高：右侧牌始终在左侧牌之上
    el.style.zIndex = String(1000 + idx);

    if (gameState.phase === 'burying' && gameState.myIndex === gameState.bankerIndex) {
      if (burySelectedIds.has(card.id)) el.classList.add('selected');
    } else if (preserveSelected && gameState.selectedCardIds.has(card.id)) {
      el.classList.add('selected');
    }
    container.appendChild(el);
    newCardEls.push(el);
  });

  if (prevRects && prevRects.size > 0 && newCardEls.length > 0) {
    newCardEls.forEach(el => {
      const prev = prevRects.get(el.dataset.cardId);
      if (!prev) return;
      const next = el.getBoundingClientRect();
      const dx = prev.left - next.left;
      const dy = prev.top - next.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      el.style.transition = 'none';
      el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    });
    // 强制一次重排后再开启 0.3s FLIP 平滑过渡
    void container.offsetWidth;
    requestAnimationFrame(() => {
      newCardEls.forEach(el => {
        if (!el.style.transform) return;
        el.classList.add('hl-sorting');
        el.style.transition = '';
        el.style.transform = '';
        setTimeout(() => {
          el.classList.remove('hl-sorting');
        }, 320);
      });
    });
  }

  const mainCount = gameState.myHand.filter(c => isMain(c)).length;
  document.getElementById('self-count').textContent = `${gameState.myHand.length}张（主牌${mainCount}张）`;
  updatePlayButton();
}

function sortHand(hand) {
  const valueOrder = { 'A': 14, 'K': 13, 'Q': 12, 'J': 11, '10': 10, '9': 9, '8': 8, '7': 7, '6': 6, '5': 5, '4': 4, '3': 3, '2': 2 };
  const ts = gameState.trumpSuit;
  const lv = gameState.currentLevel;

  // 主牌权重（越大排越前/左）
  function mainWeight(c) {
    if (c.jokerType === 'big')   return 100;
    if (c.jokerType === 'small') return 90;
    if (c.value === lv && c.suit === ts) return 80;
    if (c.value === lv)                  return 70;
    if (c.value === '2' && c.suit === ts) return 60;
    if (c.value === '2')                 return 50;
    if (c.suit === ts) return 30 + (valueOrder[c.value] || 0);
    return 0;
  }

  // 花色排列：主花色 → 异色 → 同色 → 异色（相邻花色颜色不同）
  // 红: heart, diamond  黑: spade, club
  const colorAlternate = {
    heart:   { 2: 'spade',   3: 'diamond', 4: 'club' },
    diamond: { 2: 'club',    3: 'heart',   4: 'spade' },
    spade:   { 2: 'heart',   3: 'club',    4: 'diamond' },
    club:    { 2: 'diamond', 3: 'spade',   4: 'heart' }
  };

  function getSuitOrder() {
    if (!ts) return { spade: 1, heart: 2, diamond: 3, club: 4 };
    const order = {};
    order[ts] = 1;
    const alt = colorAlternate[ts];
    order[alt[2]] = 2;
    order[alt[3]] = 3;
    order[alt[4]] = 4;
    return order;
  }

  const suitOrder = getSuitOrder();
  const groupCounts = new Map();
  if (handSortMode === 'type') {
    hand.forEach(c => {
      const k = `${isMain(c) ? '__main__' : c.suit}|${c.value}`;
      groupCounts.set(k, (groupCounts.get(k) || 0) + 1);
    });
  }

  function cardPowerCmp(a, b) {
    const aMain = isMain(a);
    const bMain = isMain(b);
    if (aMain !== bMain) return aMain ? -1 : 1;
    if (aMain && bMain) {
      const wa = mainWeight(a);
      const wb = mainWeight(b);
      if (wa !== wb) return wb - wa;
    } else {
      const vDiff = (valueOrder[b.value] || 0) - (valueOrder[a.value] || 0);
      if (vDiff !== 0) return vDiff;
    }
    if (!a.isJoker && !b.isJoker && a.suit !== b.suit) {
      const sa = suitOrder[a.suit] || 9;
      const sb = suitOrder[b.suit] || 9;
      if (sa !== sb) return sa - sb;
    }
    return (valueOrder[b.value] || 0) - (valueOrder[a.value] || 0);
  }

  return [...hand].sort((a, b) => {
    if (handSortMode === 'power') {
      return cardPowerCmp(a, b);
    }

    if (handSortMode === 'type') {
      const ca = Math.min(3, groupCounts.get(`${isMain(a) ? '__main__' : a.suit}|${a.value}`) || 1);
      const cb = Math.min(3, groupCounts.get(`${isMain(b) ? '__main__' : b.suit}|${b.value}`) || 1);
      if (ca !== cb) return cb - ca;
      return cardPowerCmp(a, b);
    }

    const aMain = isMain(a);
    const bMain = isMain(b);

    // 主牌在最左（归入主花色组）
    if (aMain && !bMain) return -1;
    if (!aMain && bMain) return 1;

    // 都是主牌：先按牌力层级，同级牌（级牌、常主2等）按花色聚在一起
    if (aMain && bMain) {
      const wa = mainWeight(a);
      const wb = mainWeight(b);
      if (wa !== wb) return wb - wa;
      if (!a.isJoker && !b.isJoker && a.suit !== b.suit) {
        const sa = suitOrder[a.suit] || 9;
        const sb = suitOrder[b.suit] || 9;
        if (sa !== sb) return sa - sb;
      }
      return (valueOrder[b.value] || 0) - (valueOrder[a.value] || 0);
    }

    // 都是副牌：按花色分组，同花色按点数从大到小
    const sa = suitOrder[a.suit] || 9;
    const sb = suitOrder[b.suit] || 9;
    if (sa !== sb) return sa - sb;
    return (valueOrder[b.value] || 0) - (valueOrder[a.value] || 0);
  });
}

function isMain(card) {
  if (card.isJoker) return true;
  if (card.value === gameState.currentLevel) return true;
  if (card.value === '2') return true;  // 2是常主
  if (gameState.trumpSuit && card.suit === gameState.trumpSuit) return true;
  return false;
}

function toggleSelectCard(cardId, el) {
  if (gameState.phase !== 'playing' || gameState.currentTurn !== gameState.myIndex) return;

  if (gameState.selectedCardIds.has(cardId)) {
    gameState.selectedCardIds.delete(cardId);
    el.classList.remove('selected');
  } else {
    gameState.selectedCardIds.add(cardId);
    el.classList.add('selected');
  }
  updatePlayButton();
}

function updatePlayButton() {
  const btn = document.getElementById('playBtn');
  const hintBtn = document.getElementById('hintBtn');
  const isMyTurn = gameState.phase === 'playing' && gameState.currentTurn === gameState.myIndex;
  const n = gameState.selectedCardIds.size;
  let countOk = false;
  if (n > 0) {
    const lead = gameState.roundLeadCount;
    if (lead == null) {
      countOk = n >= 1 && n <= 3;
    } else {
      countOk = n === lead;
    }
  }
  if (btn) {
    btn.disabled = !isMyTurn || !countOk || playSubmitPending;
    btn.textContent = playSubmitPending ? '出牌中...' : '出牌';
  }
  if (hintBtn) hintBtn.disabled = !isMyTurn || Date.now() < playHintCooldownUntil;
}

function requestPlayHint() {
  if (gameState.phase !== 'playing' || gameState.currentTurn !== gameState.myIndex) {
    showNotification('当前不是您的出牌回合', 'info', 1800);
    return;
  }
  const now = Date.now();
  if (now < playHintCooldownUntil) return;
  if (!socket) return;

  playHintCooldownUntil = now + 1000;
  updatePlayButton();
  if (playHintCooldownTimer) clearTimeout(playHintCooldownTimer);
  playHintCooldownTimer = setTimeout(() => {
    playHintCooldownTimer = null;
    updatePlayButton();
  }, 1020);

  socket.send('requestHint', {});
}

function hideVipHintBanner() {
  if (vipHintBannerTimer) {
    clearTimeout(vipHintBannerTimer);
    vipHintBannerTimer = null;
  }
  const el = document.getElementById('vipHintBanner');
  if (el) {
    el.style.display = 'none';
    el.innerHTML = '';
  }
}

function showVipHintBanner(analysis) {
  const el = document.getElementById('vipHintBanner');
  if (!el || !analysis) {
    hideVipHintBanner();
    return;
  }
  if (vipHintBannerTimer) {
    clearTimeout(vipHintBannerTimer);
    vipHintBannerTimer = null;
  }
  const beatProb = Number.isFinite(Number(analysis.oppBeatProb)) ? Number(analysis.oppBeatProb) : 0;
  const probCls = beatProb <= 25 ? 'is-low' : (beatProb <= 55 ? 'is-mid' : 'is-high');
  const trickScore = Number(analysis.trickScore) || 0;
  const worlds = Number(analysis.rolloutWorlds) || 0;
  const masterTag = analysis.isMasterCard ? '<span class="vip-hint-pill is-low">绝顶必赢</span>' : '';
  const worldsTag = worlds > 0 ? `<span class="vip-hint-pill">推演 ${worlds} 局</span>` : '';
  const scoreTag = trickScore > 0 ? `<span class="vip-hint-pill">本墩 ${trickScore} 分</span>` : '';
  const partnerSignalTag = analysis.partnerNoScoreSignal
    ? '<span class="vip-hint-pill">对家上次无分·省牌</span>'
    : (Number(analysis.lastOppHasScoreProb) >= 35
      ? `<span class="vip-hint-pill is-mid">末家藏分 ${Number(analysis.lastOppHasScoreProb)}%</span>`
      : (Number(analysis.partnerHasScoreProb) >= 35
        ? `<span class="vip-hint-pill is-low">对家藏分 ${Number(analysis.partnerHasScoreProb)}%</span>`
        : ''));
  const sitText = analysis.situationText ? `<div class="vip-hint-sit">局势：${escapeHtml(analysis.situationText)}</div>` : '';

  el.innerHTML = `
    <span class="vip-hint-tag">🧠 ${escapeHtml(analysis.actionLabel || 'VIP 军师')}</span>
    <span class="vip-hint-pill ${probCls}">被压概率 ${beatProb}%</span>
    ${masterTag}${scoreTag}${partnerSignalTag}${worldsTag}
    <span class="vip-hint-reason">${escapeHtml(analysis.reason || '')}</span>
    <button type="button" class="vip-hint-close" aria-label="关闭建议" onclick="hideVipHintBanner()">×</button>
    ${sitText}
  `;
  el.style.display = 'flex';
  vipHintBannerTimer = setTimeout(() => {
    vipHintBannerTimer = null;
    hideVipHintBanner();
  }, 7000);
}

function handlePlayHint(msg) {
  if (gameState.phase !== 'playing' || gameState.currentTurn !== gameState.myIndex) return;
  const cardIds = Array.isArray(msg && msg.cardIds) ? msg.cardIds : [];
  if (cardIds.length === 0) {
    hideVipHintBanner();
    showNotification('暂无可推荐的合法出牌', 'info', 2000);
    return;
  }

  const targetSet = new Set(cardIds);
  const container = document.getElementById('handCards');
  gameState.selectedCardIds = new Set();

  if (container) {
    const cardEls = container.querySelectorAll('.card');
    cardEls.forEach((el) => {
      const cid = el.dataset.cardId;
      if (cid && targetSet.has(cid)) {
        el.classList.add('selected');
        gameState.selectedCardIds.add(cid);
      } else {
        el.classList.remove('selected');
      }
    });
  }

  updatePlayButton();
  const isVipHint = (msg && (msg.strategy === 'vip' || msg.strategy === 'smart' || msg.strategy === 'ai'))
    || (typeof getCardCounterEnabledFromSession === 'function' && getCardCounterEnabledFromSession());
  if (isVipHint && msg && msg.analysis) {
    showVipHintBanner(msg.analysis);
    showNotification(`VIP 军师：${msg.analysis.actionLabel || '智能出牌建议'}`, 'success', 1800);
  } else {
    hideVipHintBanner();
    showNotification(isVipHint ? 'VIP 智能出牌建议' : '已选中推荐合法出牌', 'success', 2000);
  }
}

// ===================== 出牌 =====================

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

function showPlayedCards(slot, cards, opts = {}) {
  const area = document.getElementById(`played-${slot}`);
  if (!area) return;
  area.innerHTML = '';
  area.classList.remove('trick-gathering', 'card-fly-in-top', 'card-fly-in-bottom', 'card-fly-in-left', 'card-fly-in-right');
  area.style.transform = '';
  area.style.opacity = '';

  cards.forEach((card, idx) => {
    const el = createCardEl(card, {
      trumpSuit: gameState.trumpSuit,
      currentLevel: gameState.currentLevel
    });
    el.dataset.cardId = card.id;
    // 出牌区的牌不需要完全展开显示，采用部分重叠展示
    el.style.cssText = 'width:52px;height:76px;cursor:default;pointer-events:none;';
    if (idx > 0) {
      el.style.marginLeft = '-28px';
    }
    area.appendChild(el);
  });

  if (opts.animate !== false && !isReducedMotionPref()) {
    void area.offsetWidth;
    area.classList.add(`card-fly-in-${slot}`);
    setTimeout(() => {
      area.classList.remove(`card-fly-in-${slot}`);
    }, 280);
  }

  gameState.playedCards[slot] = cards;
}

function clearPlayedCards() {
  if (trickGatherTimer) {
    clearTimeout(trickGatherTimer);
    trickGatherTimer = null;
  }
  ['top', 'bottom', 'left', 'right'].forEach(slot => {
    const el = document.getElementById(`played-${slot}`);
    if (el) {
      el.innerHTML = '';
      el.classList.remove('trick-gathering', 'card-fly-in-top', 'card-fly-in-bottom', 'card-fly-in-left', 'card-fly-in-right');
      el.style.transform = '';
      el.style.opacity = '';
    }
  });
  gameState.playedCards = {};
}

function getSlotGatherVector(slot) {
  switch (slot) {
    case 'top':    return { x: 0, y: -90 };
    case 'bottom': return { x: 0, y: 90 };
    case 'left':   return { x: -110, y: 0 };
    case 'right':  return { x: 110, y: 0 };
    default:       return { x: 0, y: 0 };
  }
}

function playTrickScoreFloat(winnerSlot, roundScore, winnerIsBankerTeam) {
  const zone = document.getElementById('playZone');
  if (!zone || !roundScore || roundScore <= 0) return;
  const chip = document.createElement('div');
  chip.className = `trick-score-float${winnerIsBankerTeam ? '' : ' is-idle'}`;
  chip.textContent = `+${roundScore} 分`;
  zone.appendChild(chip);

  if (isReducedMotionPref()) {
    chip.classList.add('show');
    setTimeout(() => { if (chip.parentNode) chip.parentNode.removeChild(chip); }, 950);
    return;
  }

  const vec = getSlotGatherVector(winnerSlot);
  requestAnimationFrame(() => {
    chip.classList.add('show');
    chip.style.transform = `translate(calc(-50% + ${vec.x}px), calc(-50% + ${vec.y}px)) scale(1.06)`;
  });
  setTimeout(() => {
    chip.classList.add('fade');
  }, 560);
  setTimeout(() => {
    if (chip.parentNode) chip.parentNode.removeChild(chip);
  }, 1050);
}

function triggerTrickGatherAnimation(winnerSlot) {
  const infoEl = document.getElementById(`info-${winnerSlot}`);
  if (infoEl) {
    infoEl.classList.remove('trick-winner-pulse');
    void infoEl.offsetWidth;
    infoEl.classList.add('trick-winner-pulse');
    setTimeout(() => infoEl.classList.remove('trick-winner-pulse'), 760);
  }
  if (isReducedMotionPref()) return;
  const vec = getSlotGatherVector(winnerSlot);
  ['top', 'bottom', 'left', 'right'].forEach(slot => {
    const el = document.getElementById(`played-${slot}`);
    if (!el || !el.children.length) return;
    el.classList.add('trick-gathering');
    el.style.transform = (slot === 'left' || slot === 'right')
      ? `translate(${vec.x * 0.55}px, calc(-50% + ${vec.y * 0.55}px)) scale(0.32)`
      : `translate(calc(-50% + ${vec.x * 0.55}px), ${vec.y * 0.55}px) scale(0.32)`;
  });
}

// ===================== 回合管理 =====================

function setCurrentTurn(turnIdx) {
  clearPlayTurnCountdown();
  clearPlaySubmitPending();
  gameState.currentTurn = turnIdx;
  const slots = ['bottom', 'right', 'top', 'left'];

  // 清除所有高亮
  ['bottom', 'top', 'left', 'right'].forEach(s => {
    const el = document.getElementById(`turn-${s}`);
    if (el) el.classList.remove('active');
  });

  if (turnIdx < 0) return;

  const player = gameState.players[turnIdx];
  if (!player) return;

  const slot = getRelativeSlot(player.position);
  const turnEl = document.getElementById(`turn-${slot}`);
  if (turnEl) turnEl.classList.add('active');

  const isMyTurn = turnIdx === gameState.myIndex;
  setTurnIndicator(isMyTurn ? '轮到您出牌！' : `等待 ${player.name} 出牌`);
  updatePlayButton();

  if (isMyTurn) {
    showNotification('轮到您出牌了！', 'success', 2000);
    playSoundFx('playTurn');
  }
}

function handleRoundEnd(msg) {
  hideVipHintBanner();
  const { winner, winnerName, roundScore, idleScore, plays, winnerIsBankerTeam, playerRoundScores, playerScoreCards } = msg;
  gameState.idleScore = idleScore;
  setScore(idleScore);
  if (playerRoundScores) gameState.playerRoundScores = playerRoundScores;
  if (playerScoreCards) gameState.playerScoreCards = playerScoreCards;
  updatePlayerScoresDisplay();

  gameState.lastRoundPlays = plays || [];
  gameState.lastRoundWinner = winner;

  const btn = document.getElementById('lastRoundBtn');
  if (btn) btn.style.display = 'block';

  const teamLabel = winnerIsBankerTeam ? '庄家' : '闲家';
  const winnerPlayer = gameState.players && gameState.players[winner];
  const winnerSlot = winner === gameState.myIndex
    ? 'bottom'
    : ((winnerPlayer && winnerPlayer.position) ? getRelativeSlot(winnerPlayer.position) : 'top');

  if (trickGatherTimer) {
    clearTimeout(trickGatherTimer);
    trickGatherTimer = null;
  }
  trickGatherTimer = setTimeout(() => {
    trickGatherTimer = null;
    triggerTrickGatherAnimation(winnerSlot);
    if (roundScore > 0) {
      playTrickScoreFloat(winnerSlot, roundScore, winnerIsBankerTeam);
    }
  }, 550);

  if (roundScore > 0) {
    if (winnerIsBankerTeam) {
      addMessage('系统', `${winnerName}（${teamLabel}）赢得本轮，本轮${roundScore}分归庄家。闲家总分：${idleScore}`);
    } else {
      addMessage('系统', `${winnerName}（${teamLabel}）赢得本轮，闲家+${roundScore}分。闲家总分：${idleScore}`);
    }
    if (roundScore >= 25 && typeof HuolongFX !== 'undefined' && HuolongFX) {
      HuolongFX.showScoreBurst({ roundScore, winnerName, winnerIsBankerTeam });
    }
  } else {
    addMessage('系统', `${winnerName}（${teamLabel}）赢得本轮（无分牌）`);
  }
}

function handleNewRound(msg) {
  hideVipHintBanner();
  clearPlayedCards();
  gameState.roundLeadCount = null;
  setCurrentTurn(msg.currentTurn);
  gameState.idleScore = msg.idleScore;
  setScore(msg.idleScore);
  if (msg.playerRoundScores) gameState.playerRoundScores = msg.playerRoundScores;
  if (msg.playerScoreCards) gameState.playerScoreCards = msg.playerScoreCards;
  updatePlayerScoresDisplay();
}

// ===================== 游戏结束 =====================

function handleGameEnd(msg) {
  hideVipHintBanner();
  hideExitVoteBar();
  closeExitGameModal();
  setExitGameBtnVisible(false);
  clearPlayTurnCountdown();
  clearPlaySubmitPending();
  burySubmitPending = false;
  if (trickGatherTimer) {
    clearTimeout(trickGatherTimer);
    trickGatherTimer = null;
  }
  resetHandDragState();
  gameState.selectedCardIds = new Set();
  gameState.phase = 'end';
  updatePlayButton();
  updateGameSideButtons();
  const lrBtnEnd = document.getElementById('lastRoundBtn');
  if (lrBtnEnd) lrBtnEnd.style.display = 'none';

  if (msg.teamLevels) gameState.teamLevels = msg.teamLevels;
  if (msg.scores) gameState.scores = msg.scores;
  if (msg.players) {
    gameState.players = msg.players;
    updatePlayerScoresDisplay();
    const me = msg.players.find(p => p.name === myName);
    if (me && typeof me.accountScore === 'number') {
      try {
        const raw = sessionStorage.getItem('site_user');
        const info = raw ? JSON.parse(raw) : {};
        info.score = me.accountScore;
        sessionStorage.setItem('site_user', JSON.stringify(info));
      } catch (_) {}
    }
  }

  const isWinnerIdle = msg.result === 'idle';
  const titleEl = document.getElementById('resultTitle');
  titleEl.textContent = msg.isBlowout ? '打通！' : (isWinnerIdle ? '闲家胜' : '庄家胜');
  titleEl.className = `result-title ${isWinnerIdle ? 'result-winner' : 'result-loser'}`;

  let scoreHtml = `
    闲家得分：<span class="score-num">${msg.idleScore}</span> / 300<br>
    庄家得分：<span class="score-num">${msg.bankerScore}</span> / 300
  `;
  if (msg.kouDi) {
    scoreHtml += `<br><span style="color:var(--accent-strong, #d97706);">闲家抠底成功！底牌分${msg.bottomScore || 0}分</span>`;
  }
  document.getElementById('resultScore').innerHTML = scoreHtml;

  let levelUpHtml = '';
  if (msg.isBlowout) {
    levelUpHtml = `<div style="color:var(--score-neg, #d23b3b);font-weight:bold;">${escapeHtml(msg.message || '')}</div>`;
  } else if (msg.levelUp > 0) {
    const side = msg.result === 'idle' ? '闲家' : '庄家';
    levelUpHtml = `${side}胜 <span class="score-num">${msg.levelUp}</span> 级`;
    if (msg.bottomBigJokers > 0) {
      levelUpHtml += `<br><span style="color:var(--accent-strong, #d97706);">底牌含 ${msg.bottomBigJokers} 个大王</span>`;
    }
  } else {
    levelUpHtml = escapeHtml(msg.message || '');
  }
  document.getElementById('resultLevelUp').innerHTML = levelUpHtml;

  // 队伍级别显示（修复队伍 B 误判为 ? 的问题）
  let teamInfoEl = document.getElementById('resultTeamInfo');
  if (!teamInfoEl) {
    teamInfoEl = document.createElement('div');
    teamInfoEl.id = 'resultTeamInfo';
    teamInfoEl.style.cssText = 'margin:10px 0;font-size:13px;color:var(--text-dim);';
    document.getElementById('resultLevelUp').after(teamInfoEl);
  }
  const myTeam = getTeamOfPlayer(gameState.myIndex);
  const myTeamLv = (gameState.teamLevels && gameState.teamLevels[myTeam] != null) ? gameState.teamLevels[myTeam] : '?';
  const oppTeamLv = (gameState.teamLevels && gameState.teamLevels[1 - myTeam] != null) ? gameState.teamLevels[1 - myTeam] : '?';
  teamInfoEl.innerHTML = `
    我方(${myTeam === 0 ? '队伍A' : '队伍B'})级别：<span style="color:var(--gold-light);font-weight:bold;">${myTeamLv}</span>
    &nbsp;|&nbsp;
    对方级别：<span style="color:var(--gold-light);font-weight:bold;">${oppTeamLv}</span>
  `;

  if (msg.nextBankerName) {
    addMessage('系统', `下一局庄家：${msg.nextBankerName}`);
  }
  if (msg.persistent && msg.persistent.trumpSuit) {
    const sym = { spade: '♠', heart: '♥', diamond: '♦', club: '♣' };
    const sn = { spade: '黑桃', heart: '红心', diamond: '方块', club: '梅花' };
    addMessage('系统', `下一局主花色沿用：${sym[msg.persistent.trumpSuit] || ''} ${sn[msg.persistent.trumpSuit] || ''}`);
  }

  // 底牌展示
  const bottomArea = document.getElementById('resultBottomCards');
  bottomArea.innerHTML = '';
  if (msg.bottomCards) {
    msg.bottomCards.forEach(card => {
      const el = createCardEl(card, {
        trumpSuit: gameState.trumpSuit,
        currentLevel: gameState.currentLevel
      });
      el.style.cssText = 'width:48px;height:70px;cursor:default;';
      bottomArea.appendChild(el);
    });
  }

  const bankerTeam = gameState.bankerIndex >= 0 ? getTeamOfPlayer(gameState.bankerIndex) : -1;
  const iAmBankerTeam = bankerTeam >= 0 ? (myTeam === bankerTeam) : false;
  const didIWin = isWinnerIdle ? !iAmBankerTeam : iAmBankerTeam;

  const isBlowoutOrBigUp = !!(msg.isBlowout || (Number(msg.levelUp) || 0) >= 3);
  const showModalNow = (skipBaseSound) => {
    if (gameState.phase !== 'end') return;
    document.getElementById('resultModal').style.display = 'flex';
    if (!skipBaseSound) {
      playSoundFx(didIWin ? 'playWin' : 'playLose');
    }
  };

  if (gameEndRevealTimer) {
    clearTimeout(gameEndRevealTimer);
    gameEndRevealTimer = null;
  }

  if (msg.kouDi && typeof HuolongFX !== 'undefined' && HuolongFX) {
    HuolongFX.showKouDi({
      bottomScore: msg.bottomScore || 0,
      bottomBigJokers: msg.bottomBigJokers || 0,
      levelUp: msg.levelUp || 0
    });
    gameEndRevealTimer = setTimeout(() => {
      gameEndRevealTimer = null;
      if (isBlowoutOrBigUp && gameState.phase === 'end') {
        const side = isWinnerIdle ? '闲家' : '庄家';
        HuolongFX.showBlowout({
          title: msg.isBlowout ? '⚡ 打通全场！' : `🏆 ${side}连升 ${msg.levelUp} 级！`,
          subtitle: msg.message || ''
        });
        showModalNow(true);
      } else {
        showModalNow(false);
      }
    }, 1200);
  } else if (isBlowoutOrBigUp && typeof HuolongFX !== 'undefined' && HuolongFX) {
    const side = isWinnerIdle ? '闲家' : '庄家';
    HuolongFX.showBlowout({
      title: msg.isBlowout ? '⚡ 打通全场！' : `🏆 ${side}连升 ${msg.levelUp} 级！`,
      subtitle: msg.message || ''
    });
    gameEndRevealTimer = setTimeout(() => {
      gameEndRevealTimer = null;
      showModalNow(true);
    }, 650);
  } else {
    showModalNow(false);
  }
}

function getTeamOfPlayer(idx) {
  const players = gameState.players || [];
  const player = players[idx];
  if (!player || !player.position) return (idx % 2 === 0) ? 0 : 1;
  const seatMap = { bottom: 0, right: 1, top: 2, left: 3 };
  const seat = seatMap[player.position];
  if (seat === undefined) return (idx % 2 === 0) ? 0 : 1;
  return (seat % 2 === 0) ? 0 : 1;
}

function updateTeamLevelDisplay() {
  const el = document.getElementById('teamLevelInfo');
  if (!el) return;
  const myTeam = getTeamOfPlayer(gameState.myIndex);
  const myLv = gameState.teamLevels[myTeam] || '2';
  const opLv = gameState.teamLevels[1 - myTeam] || '2';
  el.innerHTML = `我方：<span style="color:var(--gold-light)">${myLv}</span> | 对方：<span style="color:var(--accent-strong, #d97706)">${opLv}</span>`;
}

// ===================== 对手手牌显示 =====================

function updateHandCounts() {
  if (!gameState.players || gameState.players.length === 0) return;

  gameState.players.forEach((p, i) => {
    if (i === gameState.myIndex) return;
    const slot = getRelativeSlot(p.position);
    const countEl = document.getElementById(`${slot}-count`);
    if (countEl) countEl.textContent = '39张';

    renderOpponentCards(slot, 39);
  });
}

function updateOpponentCount(serverPos, count) {
  const slot = getRelativeSlot(serverPos);
  const countEl = document.getElementById(`${slot}-count`);
  if (countEl) countEl.textContent = `${count}张`;
  renderOpponentCards(slot, count);
}

function renderOpponentCards(slot, count) {
  const container = document.getElementById(`${slot}-cards`);
  if (!container) return;
  container.innerHTML = '';

  const displayCount = Math.min(count, 13); // 最多显示13张背面
  for (let i = 0; i < displayCount; i++) {
    container.appendChild(createCardBack());
  }
}

// ===================== 玩家名字更新 =====================

function updatePlayerNames(players) {
  if (!players || players.length === 0) return;
  gameState.players = players;

  const setSeatNameWithAvatar = (nameEl, p, fallback) => {
    if (!nameEl) return;
    const label = (p && p.name) || fallback || '-';
    if (typeof window.renderAvatarHtml === 'function') {
      const av = window.renderAvatarHtml(p && p.avatar, { username: label, vip: !!(p && p.vip), size: 22 });
      nameEl.innerHTML = `${av} ${escapeHtml(label)}`;
    } else {
      nameEl.textContent = label;
    }
  };

  players.forEach((p, i) => {
    if (i === gameState.myIndex || p.position === myPosition) {
      setSeatNameWithAvatar(document.getElementById('self-name'), p, myName);
      return;
    }
    const slot = getRelativeSlot(p.position);
    setSeatNameWithAvatar(document.getElementById(`${slot}-name`), p, '-');
  });
  updatePlayerScoresDisplay();
}

function updateBankerDisplay() {
  ['bottom', 'top', 'left', 'right'].forEach(slot => {
    const badge = document.getElementById(`banker-${slot}`);
    if (badge) badge.classList.remove('visible');
  });

  const bi = gameState.bankerIndex;
  if (bi < 0 || !gameState.players || !gameState.players[bi]) return;

  const bankerPlayer = gameState.players[bi];
  let slot;
  if (bi === gameState.myIndex) {
    slot = 'bottom';
  } else {
    slot = getRelativeSlot(bankerPlayer.position);
  }
  const badge = document.getElementById(`banker-${slot}`);
  if (badge) badge.classList.add('visible');
}

function updatePlayerScoresDisplay() {
  const scores = gameState.playerRoundScores || [0, 0, 0, 0];
  const players = gameState.players || [];
  for (let i = 0; i < 4; i++) {
    let slot;
    if (i === gameState.myIndex) slot = 'bottom';
    else if (players[i]) slot = getRelativeSlot(players[i].position);
    else continue;

    const roundEl = document.getElementById('score-' + slot);
    if (roundEl) roundEl.textContent = '本局' + (scores[i] || 0) + '分';

    const acctEl = document.getElementById('acct-' + slot);
    const p = players[i];
    if (!acctEl) continue;
    if (p && p.isBot) {
      acctEl.textContent = '';
      acctEl.style.display = 'none';
    } else {
      acctEl.style.display = '';
      const acct = (p && typeof p.accountScore === 'number') ? p.accountScore : 0;
      acctEl.textContent = '总' + acct;
    }
  }
}

// 得分悬浮提示与上一轮出牌弹窗已拆至 ./game-panels.js

// ===================== 状态显示 =====================

function setTurnIndicator(text) {
  const el = document.getElementById('turnIndicator');
  if (el) el.textContent = text;
}

function setScore(score) {
  const el = document.getElementById('scoreVal');
  if (el) el.textContent = score;
}

// ===================== 托管 =====================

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

function renderExitVoteBar() {
  const bar = document.getElementById('exitVoteBar');
  if (!bar || !exitVoteState) return;
  const remainSec = Math.max(0, Math.ceil((exitVoteState.expiresAt - Date.now()) / 1000));
  const modeLabel = exitVoteState.mode === 'surrender' ? '本队投降（负方 -10 / 胜方 +10）' : '协商无损散局（0 分变动）';
  const needMyVote = Array.isArray(exitVoteState.requiredVoters) &&
    exitVoteState.requiredVoters.includes(gameState.myIndex) &&
    !(Array.isArray(exitVoteState.agreedList) && exitVoteState.agreedList.includes(gameState.myIndex));

  const actionHtml = needMyVote
    ? `<div class="exit-vote-actions">
        <button type="button" class="btn-exit-agree" onclick="respondExitVote(true)">同意</button>
        <button type="button" class="btn-exit-reject" onclick="respondExitVote(false)">拒绝</button>
      </div>`
    : `<span class="vip-hint-pill">已同意 ${Number(exitVoteState.agreedCount) || 0}/${Number(exitVoteState.totalRequired) || 1}</span>`;

  bar.innerHTML = `
    <span class="vip-hint-tag">🏳️ ${escapeHtml(modeLabel)}</span>
    <span class="exit-vote-msg">${escapeHtml(exitVoteState.initiatorName || '')} 发起申请（剩余 ${remainSec}s）</span>
    ${actionHtml}
  `;
  bar.style.display = 'flex';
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
