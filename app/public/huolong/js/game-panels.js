// ===================== 攉龙局内辅助弹窗（底牌 / 分牌悬浮 / 上一轮回顾） =====================

function syncBottomCardsState(msg) {
  gameState.bottomHasBigJoker = !!msg.bottomHasBigJoker;
  gameState.peekBottomCards = (msg.peekBottomCards && msg.peekBottomCards.length > 0)
    ? msg.peekBottomCards
    : null;
  gameState.bottomVisible = msg.bottomVisible !== false && !!gameState.peekBottomCards;
}

function renderBottomCardsRow(container, cards, cardW, cardH) {
  if (!container) return;
  container.innerHTML = '';
  const list = cards || [];
  if (!list.length) return;
  list.forEach(c => {
    const el = createCardEl(c, {
      trumpSuit: gameState.trumpSuit,
      currentLevel: gameState.currentLevel
    });
    el.style.cssText = `width:${cardW}px;height:${cardH}px;cursor:default;pointer-events:none;`;
    container.appendChild(el);
  });
}

/** 出牌阶段显示「底牌」；记牌器仅对 VIP 账号显示 */
function updateGameSideButtons() {
  applyCardCounterAccess(getCardCounterEnabledFromSession());
  const bBtn = document.getElementById('bottomCardsBtn');
  if (bBtn) {
    const show = gameState.phase === 'playing' || gameState.phase === 'jokerClaim';
    const canView = show && gameState.bottomVisible && gameState.peekBottomCards;
    bBtn.style.display = canView ? 'block' : 'none';
    if (canView) {
      bBtn.title = gameState.bottomHasBigJoker
        ? '查看本局底牌（底牌含大王，明牌）'
        : '查看本局底牌（仅庄家可见）';
    }
  }
}

/** 本局底牌：扣底后按可见性点击查看 */
function showBuriedBottomModal() {
  if (gameState.phase !== 'playing' && gameState.phase !== 'jokerClaim') {
    showNotification('当前无法查看底牌', 'info');
    return;
  }
  if (!gameState.peekBottomCards || !gameState.peekBottomCards.length) {
    showNotification('暂无底牌信息', 'info');
    return;
  }
  const old = document.getElementById('buriedBottomOverlay');
  if (old) old.remove();

  const overlay = document.createElement('div');
  overlay.id = 'buriedBottomOverlay';
  overlay.className = 'last-round-overlay';
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });

  const box = document.createElement('div');
  box.className = 'last-round-box';

  const title = document.createElement('div');
  title.className = 'last-round-title';
  title.textContent = `本局底牌（共 ${gameState.peekBottomCards.length} 张）`;

  const row = document.createElement('div');
  row.className = 'last-round-cards';
  row.style.cssText = 'justify-content:center;flex-wrap:wrap;padding:12px 4px;gap:6px;';

  renderBottomCardsRow(row, gameState.peekBottomCards, 48, 70);

  const hint = document.createElement('div');
  hint.className = 'last-round-close';
  hint.textContent = '点击空白处关闭';

  box.appendChild(title);
  box.appendChild(row);
  box.appendChild(hint);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
}

function getPlayerIndexBySlot(slot) {
  const players = gameState.players || [];
  for (let i = 0; i < players.length; i++) {
    if (i === gameState.myIndex && slot === 'bottom') return i;
    if (i !== gameState.myIndex) {
      const s = getRelativeSlot(players[i].position);
      if (s === slot) return i;
    }
  }
  return -1;
}

function showScoreCardsForSlot(slot, anchorEl) {
  const idx = getPlayerIndexBySlot(slot);
  if (idx < 0) return;
  const allCards = (gameState.playerScoreCards && gameState.playerScoreCards[idx]) || [];
  const scoreCards = allCards.filter(c => (c && c.value && (c.value === '5' || c.value === '10' || c.value === 'K')));
  if (scoreCards.length === 0) return;

  let overlay = document.getElementById('scoreCardsOverlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'scoreCardsOverlay';
    overlay.style.position = 'absolute';
    overlay.style.zIndex = '120';
    overlay.style.background = 'var(--panel-bg)';
    overlay.style.color = 'var(--panel-text)';
    overlay.style.border = '1px solid var(--panel-border)';
    overlay.style.borderRadius = '8px';
    overlay.style.padding = '6px 10px';
    overlay.style.boxShadow = '0 4px 14px var(--panel-shadow, rgba(0,0,0,0.45))';
    overlay.style.display = 'none';
    overlay.style.pointerEvents = 'none';
    document.body.appendChild(overlay);
  }
  overlay.innerHTML = '';

  const title = document.createElement('div');
  title.textContent = '本局已获分牌：';
  title.style.color = 'var(--panel-title)';
  title.style.fontSize = '12px';
  title.style.marginBottom = '4px';
  overlay.appendChild(title);

  const row = document.createElement('div');
  row.style.display = 'flex';
  row.style.gap = '4px';
  scoreCards.forEach(card => {
    const el = createCardEl(card, {
      trumpSuit: gameState.trumpSuit,
      currentLevel: gameState.currentLevel
    });
    el.style.width = '40px';
    el.style.height = '56px';
    el.style.cursor = 'default';
    el.style.pointerEvents = 'none';
    row.appendChild(el);
  });
  overlay.appendChild(row);

  const rect = anchorEl.getBoundingClientRect();
  overlay.style.left = rect.left + 'px';
  overlay.style.top = (rect.top - 70) + 'px';
  overlay.style.display = 'block';

  const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  const ow = overlay.offsetWidth;
  const oh = overlay.offsetHeight;

  let left = rect.left;
  if (left + ow > viewportWidth - 8) {
    left = Math.max(8, rect.right - ow);
  }

  let top = rect.top - oh - 8;
  if (top < 8) {
    top = rect.bottom + 8;
    if (top + oh > viewportHeight - 8) {
      top = Math.max(8, viewportHeight - oh - 8);
    }
  }

  overlay.style.left = left + 'px';
  overlay.style.top = top + 'px';
}

function hideScoreCardsOverlay() {
  const overlay = document.getElementById('scoreCardsOverlay');
  if (overlay) overlay.style.display = 'none';
}

function showLastRound() {
  const plays = gameState.lastRoundPlays;
  if (!plays || plays.length === 0) {
    showNotification('暂无上一轮记录', 'info');
    return;
  }

  const existing = document.getElementById('lastRoundOverlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'lastRoundOverlay';
  overlay.className = 'last-round-overlay';
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });

  const esc = typeof escapeHtml === 'function' ? escapeHtml : (s => String(s || ''));
  let html = '<div class="last-round-box"><div class="last-round-title">上一轮出牌</div>';
  plays.forEach(p => {
    const isWinner = p.playerIndex === gameState.lastRoundWinner;
    html += `<div class="last-round-player${isWinner ? ' winner' : ''}">`;
    html += `<span class="last-round-pname">${esc(p.playerName)}${isWinner ? ' 👑' : ''}</span>`;
    html += '<span class="last-round-cards" id="lr-cards-' + p.playerIndex + '"></span>';
    html += '</div>';
  });
  html += '<div class="last-round-close">点击空白处关闭</div></div>';
  overlay.innerHTML = html;
  document.body.appendChild(overlay);

  plays.forEach(p => {
    const container = document.getElementById('lr-cards-' + p.playerIndex);
    if (!container) return;
    p.cards.forEach(card => {
      const el = createCardEl(card, {
        trumpSuit: gameState.trumpSuit,
        currentLevel: gameState.currentLevel
      });
      el.style.cssText = 'width:48px;height:70px;cursor:default;pointer-events:none;';
      container.appendChild(el);
    });
  });
}

// ===================== 音效开关与 2v2 快捷短语气泡 =====================

const QUICK_CHAT_PHRASES = [
  { id: '1', text: '快点出牌吧 ⏱️' },
  { id: '2', text: '队友给力！👍' },
  { id: '3', text: '打得好！👏' },
  { id: '4', text: '没主了，靠你了 🙏' },
  { id: '5', text: '有大牌，放心冲 💪' },
  { id: '6', text: '这把稳了 😎' },
  { id: '7', text: '手气太差了 😅' },
  { id: '8', text: '不好意思，打错了 🙈' },
  { id: '9', text: '合作愉快！🤝' },
  { id: '10', text: '哈哈哈哈 😂' }
];

const QUICK_CHAT_COOLDOWN_MS = 3000;
let quickChatCooldownUntil = 0;
let quickChatCooldownTimer = null;
const quickChatBubbleTimers = {};

function initSoundAndQuickChat() {
  if (typeof SoundFX !== 'undefined' && SoundFX && typeof SoundFX.bindToggleButton === 'function') {
    SoundFX.bindToggleButton('soundToggleBtn');
  }

  const grid = document.getElementById('quickChatGrid');
  if (grid && !grid.dataset.inited) {
    grid.dataset.inited = '1';
    grid.innerHTML = '';
    QUICK_CHAT_PHRASES.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quick-chat-item';
      btn.dataset.phraseId = item.id;
      btn.textContent = item.text;
      btn.addEventListener('click', () => sendQuickChatPhrase(item.id));
      grid.appendChild(btn);
    });
  }

  document.addEventListener('click', (e) => {
    const panel = document.getElementById('quickChatPanel');
    const trigger = document.getElementById('quickChatBtn');
    if (!panel || !panel.classList.contains('show')) return;
    if (panel.contains(e.target) || (trigger && trigger.contains(e.target))) return;
    toggleQuickChatPanel(false);
  });
}

function toggleQuickChatPanel(forceShow) {
  const panel = document.getElementById('quickChatPanel');
  const btn = document.getElementById('quickChatBtn');
  if (!panel) return;
  const show = typeof forceShow === 'boolean' ? forceShow : !panel.classList.contains('show');
  panel.classList.toggle('show', show);
  if (btn) btn.classList.toggle('active', show);
  updateQuickChatCooldownUI();
}

function updateQuickChatCooldownUI() {
  const remainMs = Math.max(0, quickChatCooldownUntil - Date.now());
  const remainSec = Math.ceil(remainMs / 1000);
  const hintEl = document.getElementById('quickChatCooldownHint');
  const btn = document.getElementById('quickChatBtn');
  const items = document.querySelectorAll('#quickChatGrid .quick-chat-item');

  if (remainSec > 0) {
    if (hintEl) hintEl.textContent = `${remainSec}s 后可再发送`;
    if (btn) btn.textContent = `💬 ${remainSec}s`;
    items.forEach((el) => { el.disabled = true; });
  } else {
    if (hintEl) hintEl.textContent = '';
    if (btn) btn.textContent = '💬 快捷语';
    items.forEach((el) => { el.disabled = false; });
    if (quickChatCooldownTimer) {
      clearInterval(quickChatCooldownTimer);
      quickChatCooldownTimer = null;
    }
  }
}

function sendQuickChatPhrase(phraseId) {
  const now = Date.now();
  if (now < quickChatCooldownUntil) {
    const sec = Math.ceil((quickChatCooldownUntil - now) / 1000);
    showNotification(`发送太快了，请 ${sec} 秒后再试`, 'info', 1500);
    return;
  }
  if (!socket) return;
  socket.send('quickChat', { phraseId: String(phraseId) });
  toggleQuickChatPanel(false);

  quickChatCooldownUntil = now + QUICK_CHAT_COOLDOWN_MS;
  updateQuickChatCooldownUI();
  if (quickChatCooldownTimer) clearInterval(quickChatCooldownTimer);
  quickChatCooldownTimer = setInterval(updateQuickChatCooldownUI, 250);
}

function showQuickChatBubble(msg) {
  if (!msg) return;
  const slot = getRelativeSlot(msg.position);
  const bubble = document.getElementById(`chat-bubble-${slot}`);
  if (!bubble) return;

  const esc = typeof escapeHtml === 'function'
    ? escapeHtml
    : (s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));

  const nameText = esc(msg.playerName || '');
  const phraseText = esc(msg.text || '');
  if (!phraseText) return;

  bubble.innerHTML = nameText
    ? `<span class="qcb-name">${nameText}：</span><span>${phraseText}</span>`
    : `<span>${phraseText}</span>`;
  bubble.classList.add('show');

  if (quickChatBubbleTimers[slot]) {
    clearTimeout(quickChatBubbleTimers[slot]);
  }
  quickChatBubbleTimers[slot] = setTimeout(() => {
    bubble.classList.remove('show');
    delete quickChatBubbleTimers[slot];
  }, 2500);

  if (typeof SoundFX !== 'undefined' && SoundFX) {
    SoundFX.playChat();
  }
}
