// ===================== 首页逻辑 =====================

// 未登录则跳转到登录页（登录信息按标签页隔离）
(function ensureLoggedIn() {
  try {
    // 手机端兼容：尝试从 URL 恢复 session token
    const params = new URLSearchParams(location.search);
    const siteToken = params.get('st');
    if (siteToken) {
      console.log('[攉龙首页] 从 URL 恢复 session token');
      setSiteToken(siteToken);
      // 清理 URL 参数（保留 t 参数）
      const t = params.get('t');
      const cleanUrl = t ? `${location.pathname}?t=${encodeURIComponent(t)}` : location.pathname;
      history.replaceState(null, '', cleanUrl);
    }
    
    const raw = sessionStorage.getItem('site_user');
    if (!raw) {
      location.href = '/login.html';
      return;
    }
    const info = JSON.parse(raw);
    if (!info || !info.username) {
      location.href = '/login.html';
      return;
    }
    // 把登录用户名同步为默认昵称（写入 localStorage，供后续标签使用）
    setPlayerName(info.username);
  } catch (_) {
    location.href = '/login.html';
    return;
  }
})();

const socket = new GameSocket(onMessage, onOpen);

function startHomeSocket() {
  socket.connect();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startHomeSocket);
} else {
  startHomeSocket();
}

let rooms = [];

function onOpen() {
  // 发送身份标识
  socket.send('identify', {
    playerId: getPlayerId(),
    name: getPlayerName()
  });
  socket.send('setPage', { page: 'home' });
  socket.send('getRooms');
}

function onMessage(msg) {
  switch (msg.type) {
    case 'connected':
    case 'identified':
    case 'roomListUpdate':
      if (msg.rooms) renderRoomList(msg.rooms);
      break;
    case 'forcedLogout':
      handleForcedLogout(msg);
      break;
    case 'reconnected':
      handleHomeReconnected(msg);
      break;
    case 'error':
      if (msg.message && (msg.message.includes('未登录') || msg.message.includes('重新登录'))) {
        sessionStorage.removeItem('site_user');
        location.href = '/login.html?blockAutoHome=1';
        break;
      }
      showNotification(msg.message, 'error');
      break;
  }
}

function handleForcedLogout(msg) {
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

// ===================== 玩家名字（登录后不允许修改） =====================

function saveName() {
  showNotification('登录后昵称不可修改，等于登录用户名', 'error');
}

// 页面加载时显示当前昵称和积分
window.addEventListener('DOMContentLoaded', () => {
  const name = getPlayerName();
  const preloadCurrentStyle = () => {
    try {
      if (typeof preloadCardStyleAssets === 'function') {
        preloadCardStyleAssets(getUserCardStyleMode());
      }
    } catch (_) {}
  };
  if (name) {
    document.getElementById('currentName').textContent = `当前昵称：${name}`;
    syncUserProfileFromServer(name).then((u) => {
      if (!u) return;
      const score = typeof u.score === 'number' ? u.score : 0;
      const el = document.getElementById('currentScore');
      if (el) el.textContent = `积分：${score}`;
    }).catch(() => {}).finally(preloadCurrentStyle);
  } else {
    preloadCurrentStyle();
  }
});

// ===================== 卡牌风格（与账号绑定） =====================

function getSelectedCardStyleMode() {
  const nodes = document.querySelectorAll('input[name="hlCardStyleMode"]');
  for (const n of nodes) {
    if (n && n.checked) return String(n.value || '').trim();
  }
  return '';
}

function setSelectedCardStyleMode(mode) {
  const m = (typeof normalizeCardStyleMode === 'function') ? normalizeCardStyleMode(mode) : (mode || 'classic');
  const nodes = document.querySelectorAll('input[name="hlCardStyleMode"]');
  nodes.forEach(n => { n.checked = (String(n.value) === m); });
}

let _cardStyleSaving = false;

async function saveCardStyleMode() {
  if (_cardStyleSaving) return;
  const raw = getSelectedCardStyleMode();
  const m = (typeof normalizeCardStyleMode === 'function') ? normalizeCardStyleMode(raw) : (raw || 'classic');
  _cardStyleSaving = true;
  const saveBtn = document.querySelector('#cardStyleOverlay .btn-gold');
  if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '保存中...'; }
  try {
    const res = await authFetch('/api/huolong/cardStyle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: m })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data || data.ok !== true) {
      throw new Error((data && data.message) || '保存失败');
    }

    const saved = data.cardStyle || m;
    try {
      const info = (typeof getSiteUser === 'function' ? getSiteUser() : null)
        || JSON.parse(sessionStorage.getItem('site_user') || '{}');
      info.cardStyle = saved;
      if (typeof setSiteUser === 'function') setSiteUser(info);
      else sessionStorage.setItem('site_user', JSON.stringify(info));
    } catch (_) {}
    try { localStorage.setItem('hl_card_style', saved); } catch (_) {}
    try { applyCardStyleMode && applyCardStyleMode(saved); } catch (_) {}
    try { if (typeof preloadCardStyleAssets === 'function') preloadCardStyleAssets(saved); } catch (_) {}

    showNotification('卡牌风格已保存', 'success', 1800);
    const overlay = document.getElementById('cardStyleOverlay');
    if (overlay) overlay.classList.remove('show');
  } catch (e) {
    showNotification(e && e.message ? e.message : '保存失败', 'error', 2500);
  } finally {
    _cardStyleSaving = false;
    if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = '保存'; }
  }
}

async function openCardStyleOverlay() {
  const name = getPlayerName();
  if (name) {
    await syncUserProfileFromServer(name).catch(() => {});
  }
  try { setSelectedCardStyleMode(getUserCardStyleMode()); } catch (_) { setSelectedCardStyleMode('classic'); }
}

window.openCardStyleOverlay = openCardStyleOverlay;
window.saveCardStyleMode = saveCardStyleMode;

// ===================== 大厅规则：从 rules.md 加载渲染 =====================

let __rulesLoaded = false;
let __rulesLoading = false;

function escHtmlText(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderMarkdown(md) {
  // 轻量渲染：支持 ##/### 标题、- 列表、表格、**加粗**、`行内代码`、段落/换行
  const src = String(md || '').replace(/\r\n?/g, '\n');
  const lines = src.split('\n');

  let html = '';
  let inList = false;
  let inTable = false;
  let tableHeader = null;
  let tableRows = [];

  function flushList() {
    if (!inList) return;
    html += '</ul>';
    inList = false;
  }

  function flushTable() {
    if (!inTable) return;
    const head = tableHeader || [];
    html += '<table>';
    if (head.length > 0) {
      html += '<tr>' + head.map(c => `<th>${c}</th>`).join('') + '</tr>';
    }
    tableRows.forEach(r => {
      html += '<tr>' + r.map(c => `<td>${c}</td>`).join('') + '</tr>';
    });
    html += '</table>';
    inTable = false;
    tableHeader = null;
    tableRows = [];
  }

  function fmtInline(text) {
    let s = escHtmlText(text);
    // 行内代码
    s = s.replace(/`([^`]+)`/g, '<code class="md-code">$1</code>');
    // 加粗
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    return s;
  }

  function parseTableRow(line) {
    // | a | b | 或 a | b
    const raw = line.trim();
    const trimmed = raw.startsWith('|') ? raw.slice(1) : raw;
    const trimmed2 = trimmed.endsWith('|') ? trimmed.slice(0, -1) : trimmed;
    return trimmed2.split('|').map(c => fmtInline(c.trim()));
  }

  function isTableSep(line) {
    const s = line.trim();
    if (!s.includes('|')) return false;
    const t = s.replace(/\|/g, '').trim();
    return /^:?-{3,}:?(?:\s*:?-{3,}:?)*$/.test(t.replace(/\s+/g, ' '));
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();

    // 表格：header + --- 分隔 + rows
    if (t.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      flushList();
      flushTable();
      inTable = true;
      tableHeader = parseTableRow(line);
      i += 1; // 跳过分隔线
      continue;
    }
    if (inTable) {
      if (!t || !t.includes('|')) {
        flushTable();
        // 继续正常处理当前行
      } else {
        tableRows.push(parseTableRow(line));
        continue;
      }
    }

    // 空行：结束 list/table，段落分隔
    if (!t) {
      flushList();
      flushTable();
      continue;
    }

    // 标题
    if (t.startsWith('## ')) {
      flushList();
      flushTable();
      html += `<h2>${fmtInline(t.slice(3))}</h2>`;
      continue;
    }
    if (t.startsWith('### ')) {
      flushList();
      flushTable();
      html += `<h3>${fmtInline(t.slice(4))}</h3>`;
      continue;
    }

    // 无序列表
    if (t.startsWith('- ')) {
      flushTable();
      if (!inList) {
        html += '<ul>';
        inList = true;
      }
      html += `<li>${fmtInline(t.slice(2))}</li>`;
      continue;
    }

    // 普通段落
    flushList();
    flushTable();
    html += `<p>${fmtInline(t)}</p>`;
  }

  flushList();
  flushTable();

  return html || '<p style="color:var(--text-dim)">规则为空</p>';
}

async function loadRulesOnce() {
  if (__rulesLoaded || __rulesLoading) return;
  __rulesLoading = true;
  const el = document.getElementById('rulesBody');
  if (el) el.innerHTML = '<p style="color:var(--text-dim)">正在加载规则...</p>';

  try {
    const res = await fetch('/huolong/rules.md', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const md = await res.text();
    if (el) el.innerHTML = renderMarkdown(md);
    __rulesLoaded = true;
  } catch (e) {
    if (el) {
      el.innerHTML = `<p style="color:var(--score-neg, #d23b3b)">规则加载失败：${escHtmlText(e && e.message ? e.message : '未知错误')}</p>
        <p style="color:var(--text-dim)">请稍后再试，或联系管理员。</p>`;
    }
  } finally {
    __rulesLoading = false;
  }
}

// 给 index.html 的 openRules() 调用
window.loadRulesIntoOverlay = loadRulesOnce;

// ===================== 房间列表渲染 =====================

let hlOnlyJoinable = false;

function toggleHuolongRoomFilter() {
  hlOnlyJoinable = !hlOnlyJoinable;
  const btn = document.getElementById('hlJoinableFilterBtn');
  if (btn) {
    btn.textContent = hlOnlyJoinable ? '📋 显示全部房间' : '🔍 仅看可加入';
    btn.style.background = hlOnlyJoinable ? 'rgba(200,168,75,0.28)' : '';
  }
  renderRoomList(rooms);
}
window.toggleHuolongRoomFilter = toggleHuolongRoomFilter;

function renderRoomList(roomList) {
  if (!Array.isArray(roomList)) return;
  rooms = roomList;
  const grid = document.getElementById('roomsGrid');
  if (!grid) return;
  grid.innerHTML = '';

  const myName = getPlayerName();
  const displayList = hlOnlyJoinable
    ? roomList.filter(room => {
        const players = room.players || [];
        const amInRoom = !!myName && players.some(p => p && p.name === myName);
        return amInRoom || (room.status !== 'playing' && (room.playerCount || 0) < 4);
      })
    : roomList;

  if (displayList.length === 0) {
    grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:var(--text-dim);padding:26px 12px;font-size:13px;">暂无可加入的空闲房间，点击上方按钮可切回全部房间</div>';
    return;
  }

  displayList.forEach(room => {
    const card = document.createElement('div');
    const isFull = room.playerCount >= 4;
    const isPlaying = room.status === 'playing';
    const myName = getPlayerName();
    const players = room.players || [];
    const amInRoom = !!myName && players.some(p => p && p.name === myName);

    card.className = `room-card ${isFull ? 'full' : ''} ${isPlaying ? 'playing' : ''}`;

    // 状态点
    const dotClass = isPlaying ? 'playing' : (isFull ? 'full' : '');
    const dotEl = `<div class="room-status-dot ${dotClass}"></div>`;

    // 十字结构
    const positions = ['top', 'left', 'center', 'right', 'bottom'];
    // 按位置分配玩家
    const posMap = {};
    players.forEach(p => { posMap[p.position] = p.name; });

    const topName    = posMap['top']    || '';
    const leftName   = posMap['left']   || '';
    const rightName  = posMap['right']  || '';
    const bottomName = posMap['bottom'] || '';

    card.innerHTML = `
      ${dotEl}
      <div class="cross-grid">
        <div class="cross-cell pos-top ${topName ? 'occupied' : ''}">${formatCrossName(topName)}</div>
        <div class="cross-cell pos-left ${leftName ? 'occupied' : ''}">${formatCrossName(leftName)}</div>
        <div class="cross-cell pos-center">
          <div class="room-id-label">${room.id}</div>
          <div class="room-count-label">${room.playerCount}/4</div>
        </div>
        <div class="cross-cell pos-right ${rightName ? 'occupied' : ''}">${formatCrossName(rightName)}</div>
        <div class="cross-cell pos-bottom ${bottomName ? 'occupied' : ''}">${formatCrossName(bottomName)}</div>
      </div>
    `;

    // 情况1：自己就是这个房间的玩家（包括游戏进行中），允许点击进入房间以便断线重连
    if (amInRoom) {
      const centerCell = card.querySelector('.pos-center');
      if (centerCell) {
        centerCell.classList.add('clickable');
        centerCell.title = isPlaying ? '点击返回房间继续游戏' : '进入房间';
        centerCell.addEventListener('click', (e) => {
          e.stopPropagation();
          joinRoom(room.id);
        });
      }
    }

    // 情况2：普通进入/选座，仅在房间未满且未开局时开放
    if (!amInRoom && !isFull && !isPlaying) {
      // 中央区域：不选座位，直接进房
      const centerCell = card.querySelector('.pos-center');
      if (centerCell) {
        centerCell.classList.add('clickable');
        centerCell.addEventListener('click', (e) => {
          e.stopPropagation();
          joinRoom(room.id);
        });
      }

      // 四个末端格子：可点选具体座位（空位才可点）
      ['top', 'left', 'right', 'bottom'].forEach(pos => {
        const cell = card.querySelector(`.pos-${pos}`);
        if (!cell) return;
        const occupied = !!posMap[pos];
        if (occupied) {
          cell.title = '该座位已有玩家';
          return;
        }
        cell.classList.add('clickable');
        cell.title = '点击坐在这个位置';
        cell.addEventListener('click', (e) => {
          e.stopPropagation();
          joinRoom(room.id, pos);
        });
      });
    } else {
      card.title = isPlaying ? '游戏进行中' : '房间已满';
      if (isPlaying && !amInRoom && room.allowSpectate !== false) {
        const specBtn = document.createElement('button');
        specBtn.type = 'button';
        specBtn.className = 'btn-rules';
        specBtn.style.cssText = 'position:absolute;bottom:6px;left:50%;transform:translateX(-50%);padding:3px 10px;font-size:11px;margin:0;z-index:5;white-space:nowrap;';
        specBtn.textContent = `👁️ 观战${room.spectatorCount > 0 ? ` (${room.spectatorCount})` : ''}`;
        specBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (typeof window.enterSpectateRoom === 'function') {
            window.enterSpectateRoom('huolong', room.id);
          }
        });
        card.style.position = 'relative';
        card.appendChild(specBtn);
      }
    }

    grid.appendChild(card);
  });
}

function formatCrossName(name) {
  if (!name) return '<span style="color:var(--text-dim);opacity:0.45;">●</span>';
  // 超过4字截断
  const short = name.length > 4 ? name.slice(0, 4) + '…' : name;
  return escHtml(short);
}

// ===================== 加入房间 =====================

function handleHomeReconnected(msg) {
  const roomId = msg.roomInfo && msg.roomInfo.id;
  if (!roomId) return;
  if (msg.gameState) {
    showNotification('检测到进行中的对局，正在恢复...', 'success', 2000);
    redirectToActiveRoom('huolong', roomId, 'game').catch((e) => {
      showNotification(e.message || '无法恢复对局', 'error');
    });
    return;
  }
  showNotification('检测到您仍在房间内，正在返回...', 'success', 1500);
  joinRoom(roomId);
}

async function joinRoom(roomId, desiredPosition) {
  const name = getPlayerName();
  if (!name) {
    showNotification('请先登录', 'error');
    location.href = '/login.html?blockAutoHome=1';
    return;
  }

  sessionStorage.setItem('hl_room_id', roomId);
  sessionStorage.setItem('hl_name', name);
  if (desiredPosition) {
    sessionStorage.setItem('hl_desired_pos', desiredPosition);
  } else {
    sessionStorage.removeItem('hl_desired_pos');
  }
  socket.close();

  // 跳转到 room.html 前先向服务端申请短期进入令牌（防止手输链接直达）
  try {
    const rs = await authFetch('/api/roomAccess', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ game: 'huolong', roomId, target: 'room' })
    });
    const data = await rs.json().catch(() => ({}));
    if (!rs.ok || !data || data.ok !== true || !data.token) throw new Error(data.message || '申请令牌失败');
    location.href = `room.html?roomId=${roomId}&t=${encodeURIComponent(data.token)}`;
  } catch (e) {
    showNotification(e && e.message ? e.message : '无法进入房间', 'error', 3000);
    setTimeout(() => { location.href = '/login.html'; }, 800);
  }
}


// ===================== 快速开始 & 熟人密码房 =====================
let _privateModalMode = 'create';

function openPrivateModal(mode) {
  _privateModalMode = mode === 'join' ? 'join' : 'create';
  const title = document.getElementById('privateModalTitle');
  const idRow = document.getElementById('privateRoomIdRow');
  const idInput = document.getElementById('privateRoomIdInput');
  const pwdInput = document.getElementById('privateRoomPwdInput');
  if (title) title.textContent = _privateModalMode === 'join' ? '房号加入熟人房' : '创建熟人私人房';
  if (idRow) idRow.style.display = _privateModalMode === 'join' ? '' : 'none';
  if (idInput) idInput.value = '';
  if (pwdInput) pwdInput.value = '';
  const overlay = document.getElementById('privateRoomOverlay');
  if (overlay) overlay.classList.add('show');
}

function closePrivateModal() {
  const overlay = document.getElementById('privateRoomOverlay');
  if (overlay) overlay.classList.remove('show');
}

function navigateToHuolongRoom(roomId, token, target = 'room') {
  const name = getPlayerName();
  sessionStorage.setItem('hl_room_id', roomId);
  if (name) sessionStorage.setItem('hl_name', name);
  sessionStorage.removeItem('hl_desired_pos');
  try { socket.close(); } catch (_) {}
  const page = target === 'game' ? 'game.html' : 'room.html';
  location.href = `${page}?roomId=${roomId}&t=${encodeURIComponent(token)}`;
}

let _lobbyActionPending = false;

async function quickMatchRoom() {
  if (_lobbyActionPending) return;
  _lobbyActionPending = true;
  try {
    const res = await authFetch('/api/huolong/rooms/quickMatch', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !data.token) {
      return showNotification(data.message || '快速匹配失败', 'error', 3000);
    }
    navigateToHuolongRoom(data.roomId, data.token, data.target || 'room');
  } catch (_) {
    showNotification('网络错误，请稍后重试', 'error');
  } finally {
    _lobbyActionPending = false;
  }
}

async function submitPrivateModal() {
  if (_lobbyActionPending) return;
  const pwd = (document.getElementById('privateRoomPwdInput')?.value || '').trim();
  _lobbyActionPending = true;
  const confirmBtn = document.querySelector('#privateRoomOverlay .btn-gold');
  if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = '处理中...'; }
  try {
    if (_privateModalMode === 'create') {
      try {
        const res = await authFetch('/api/huolong/rooms/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: pwd })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok || !data.token) {
          return showNotification(data.message || '创建失败', 'error', 3000);
        }
        closePrivateModal();
        showNotification(`已创建房间 #${data.roomId}，正在进入...`, 'success', 2000);
        navigateToHuolongRoom(data.roomId, data.token, 'room');
      } catch (_) {
        showNotification('网络错误', 'error');
      }
      return;
    }

    const rid = parseInt(document.getElementById('privateRoomIdInput')?.value || '', 10);
    if (!Number.isFinite(rid)) {
      return showNotification('请输入有效的房间号', 'error');
    }
    try {
      const res = await authFetch('/api/huolong/rooms/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId: rid, password: pwd })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.token) {
        return showNotification(data.message || '加入失败', 'error', 3000);
      }
      closePrivateModal();
      navigateToHuolongRoom(data.roomId, data.token, data.target || 'room');
    } catch (_) {
      showNotification('网络错误', 'error');
    }
  } finally {
    _lobbyActionPending = false;
    if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = '确认进入'; }
  }
}

window.openPrivateModal = openPrivateModal;
window.closePrivateModal = closePrivateModal;
window.quickMatchRoom = quickMatchRoom;
window.submitPrivateModal = submitPrivateModal;
