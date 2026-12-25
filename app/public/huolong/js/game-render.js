/**
 * 攉龙对局页纯渲染/交互/结算 UI 函数（Stage 93 从 game.js 原样搬移至 game-render.js，全局函数名不变）
 * 需在 game.js 之前引入；运行时引用 game.js 的全局状态。
 */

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
      if (changed) notifyInvalidLeadSelection();
    }

    if (changed) {
      playSoundFx('playCardSelect');
    }
  };

  window.addEventListener('pointerup', (e) => finishDrag(e, false));
  window.addEventListener('pointercancel', (e) => finishDrag(e, true));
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
  notifyInvalidLeadSelection();
}

function getSelectedHandCards() {
  const ids = gameState.selectedCardIds;
  return (gameState.myHand || []).filter(c => c && ids.has(c.id));
}

function notifyInvalidLeadSelection() {
  if (gameState.roundLeadCount != null) return;
  const selectedCards = getSelectedHandCards();
  if (selectedCards.length < 2 || selectedCards.length !== gameState.selectedCardIds.size) return;
  const err = validateLeadSelection(selectedCards);
  if (err) showNotification(err, 'error', 1800);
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
      const selectedCards = getSelectedHandCards();
      countOk = selectedCards.length === n && validateLeadSelection(selectedCards) === '';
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

  // Stage 93: 本局复盘按钮（gameEnd.replayId 非空时展示，否则隐藏）
  const replayBtn = document.getElementById('resultReplayBtn');
  if (replayBtn) {
    const rid = msg && msg.replayId != null && msg.replayId !== '' ? String(msg.replayId) : '';
    if (rid) {
      replayBtn.dataset.replayId = rid;
      replayBtn.style.display = '';
    } else {
      delete replayBtn.dataset.replayId;
      replayBtn.style.display = 'none';
    }
  }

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
  // Stage 93: 本局复盘跳转
  window.openHuolongReplay = function openHuolongReplay() {
    const btn = document.getElementById('resultReplayBtn');
    const rid = btn && btn.dataset ? btn.dataset.replayId : '';
    if (!rid) return;
    location.href = '/replay.html?id=' + encodeURIComponent(rid);
  };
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

