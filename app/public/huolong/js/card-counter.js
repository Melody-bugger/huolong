// ===================== 攉龙记牌器模块（仅 VIP 账号开放） =====================

function applyCardCounterAccess(enabled) {
  const cBtn = document.getElementById('cardCounterBtn');
  if (cBtn) cBtn.style.display = enabled ? '' : 'none';
  if (!enabled) {
    const overlay = document.getElementById('cardCounterOverlay');
    if (overlay) overlay.classList.remove('show');
  }
}

function toggleCardCounter(force) {
  if (!getCardCounterEnabledFromSession()) return;
  const overlay = document.getElementById('cardCounterOverlay');
  if (!overlay) return;
  const willShow = typeof force === 'boolean' ? force : !overlay.classList.contains('show');
  overlay.classList.toggle('show', willShow);
  if (willShow) renderCardCounter();
}

function recordUsedCards(cards) {
  if (!cards || cards.length === 0) return;
  if (!gameState.usedCardIds) gameState.usedCardIds = new Set();
  if (!gameState.usedCardsById) gameState.usedCardsById = {};
  cards.forEach(c => {
    if (!c || !c.id) return;
    if (gameState.usedCardIds.has(c.id)) return;
    gameState.usedCardIds.add(c.id);
    gameState.usedCardsById[c.id] = c;
  });
}

function suitLabel(suit) {
  const sym = { spade: '♠', heart: '♥', diamond: '♦', club: '♣' }[suit] || '';
  const name = { spade: '黑桃', heart: '红心', diamond: '方块', club: '梅花' }[suit] || '';
  return `${sym} ${name}`.trim();
}

function isCardMainForCounter(card) {
  // 与服务端一致：王、2、级牌、主花色均算主牌
  if (!card) return false;
  if (card.isJoker) return true;
  if (card.value === '2') return true;
  if (gameState.currentLevel && card.value === gameState.currentLevel) return true;
  if (gameState.trumpSuit && card.suit === gameState.trumpSuit) return true;
  return false;
}

function formatCardChip(card) {
  if (!card) return '';
  if (card.isJoker) return card.jokerType === 'big' ? '大王' : '小王';
  const sym = { spade: '♠', heart: '♥', diamond: '♦', club: '♣' }[card.suit] || '';
  return `${sym}${card.value}`;
}

function cardChipClass(card) {
  if (!card) return 'cc-chip';
  if (card.isJoker) return 'cc-chip gold';
  if (card.suit === 'heart' || card.suit === 'diamond') return 'cc-chip red';
  return 'cc-chip';
}

function renderCardCounter() {
  const body = document.getElementById('cardCounterBody');
  if (!body) return;

  const cards = Object.values(gameState.usedCardsById || {});

  const mainMap = new Map();
  const suitMap = { spade: new Map(), heart: new Map(), diamond: new Map(), club: new Map() };
  function getCountKey(c) {
    if (!c) return '';
    if (c.isJoker) return `joker:${c.jokerType || ''}`;
    return `${c.suit}:${c.value}`;
  }
  function bump(map, c) {
    const k = getCountKey(c);
    if (!k) return;
    const cur = map.get(k);
    if (cur) cur.count += 1;
    else map.set(k, { card: c, count: 1 });
  }

  cards.forEach(c => {
    if (isCardMainForCounter(c)) {
      bump(mainMap, c);
    } else if (c && suitMap[c.suit]) {
      bump(suitMap[c.suit], c);
    }
  });

  const vOrder = { 'A': 14, 'K': 13, 'Q': 12, 'J': 11, '10': 10, '9': 9, '8': 8, '7': 7, '6': 6, '5': 5, '4': 4, '3': 3, '2': 2, 'SJ': 15, 'BJ': 16 };
  function sortEntries(entries) {
    entries.sort((a, b) => {
      const ca = a.card;
      const cb = b.card;
      const av = ca.isJoker ? (ca.jokerType === 'big' ? 16 : 15) : (vOrder[ca.value] || 0);
      const bv = cb.isJoker ? (cb.jokerType === 'big' ? 16 : 15) : (vOrder[cb.value] || 0);
      if (bv !== av) return bv - av;
      return (b.count || 0) - (a.count || 0);
    });
  }
  const mainEntries = Array.from(mainMap.values());
  sortEntries(mainEntries);
  const suitEntries = {
    spade: Array.from(suitMap.spade.values()),
    heart: Array.from(suitMap.heart.values()),
    diamond: Array.from(suitMap.diamond.values()),
    club: Array.from(suitMap.club.values())
  };
  Object.values(suitEntries).forEach(sortEntries);

  const trump = gameState.trumpSuit;
  const allSuits = ['spade', 'heart', 'diamond', 'club'];
  const showSuits = trump ? allSuits.filter(s => s !== trump) : allSuits;

  const rows = [];
  const mainTotal = mainEntries.reduce((sum, it) => sum + (it.count || 0), 0);
  rows.push({ title: `主牌（${mainTotal}）`, entries: mainEntries, kind: 'main' });
  showSuits.forEach(s => {
    const list = suitEntries[s] || [];
    const total = list.reduce((sum, it) => sum + (it.count || 0), 0);
    rows.push({ title: `${suitLabel(s)}（${total}）`, entries: list, kind: s });
  });

  body.innerHTML = '';
  rows.forEach(r => {
    const row = document.createElement('div');
    row.className = 'cc-row';
    const left = document.createElement('div');
    left.className = 'cc-title';
    left.textContent = r.title;
    const right = document.createElement('div');
    right.className = 'cc-cards';
    if (!r.entries || r.entries.length === 0) {
      const empty = document.createElement('span');
      empty.style.color = 'var(--panel-dim)';
      empty.style.fontSize = '12px';
      empty.textContent = '暂无';
      right.appendChild(empty);
    } else {
      r.entries.forEach(it => {
        const c = it.card;
        const chip = document.createElement('span');
        chip.className = cardChipClass(c);
        chip.textContent = formatCardChip(c) + ((it.count || 0) > 1 ? `*${it.count}` : '');
        right.appendChild(chip);
      });
    }
    row.appendChild(left);
    row.appendChild(right);
    body.appendChild(row);
  });

  const meta = document.createElement('div');
  meta.className = 'cc-meta';
  const total = (gameState.usedCardIds && gameState.usedCardIds.size) ? gameState.usedCardIds.size : cards.length;
  const trumpText = trump ? `主花色：${suitLabel(trump)}` : '主花色：未定';
  meta.textContent = `已记录：${total} 张 | ${trumpText} | 级牌：${gameState.currentLevel || '3'}`;
  body.appendChild(meta);
}
