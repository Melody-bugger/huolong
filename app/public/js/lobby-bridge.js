/**
 * 攉龙大厅兜底：WebSocket 未渲染房间时，通过 HTTP 拉取并绘制房间列表
 * 由 server.js 注入到 /huolong/index.html，不修改 public/huolong 源文件
 */
(function () {
  const path = (location.pathname || '').toLowerCase();
  if (!path.includes('/huolong/') || !path.endsWith('index.html')) return;

  function escHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatCrossName(name) {
    if (!name) return '<span style="color:rgba(255,255,255,0.15)">●</span>';
    const short = name.length > 4 ? name.slice(0, 4) + '…' : name;
    return escHtml(short);
  }

  function getPlayerName() {
    try {
      const raw = sessionStorage.getItem('site_user');
      if (raw) {
        const info = JSON.parse(raw);
        if (info && info.username) return String(info.username);
      }
    } catch (_) {}
    return sessionStorage.getItem('hl_name') || '';
  }

  async function enterRoom(roomId) {
    try {
      const res = await authFetch('/api/roomAccess', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ game: 'huolong', roomId, target: 'room' })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.token) throw new Error(data.message || '申请令牌失败');
      sessionStorage.setItem('hl_room_id', roomId);
      location.href = `room.html?roomId=${roomId}&t=${encodeURIComponent(data.token)}`;
    } catch (e) {
      if (typeof showNotification === 'function') {
        showNotification(e.message || '无法进入房间', 'error', 3000);
      }
    }
  }

  function renderRooms(roomList) {
    const grid = document.getElementById('roomsGrid');
    if (!grid || !Array.isArray(roomList) || roomList.length === 0) return false;
    if (grid.children.length > 0) return true;

    const myName = getPlayerName();
    grid.innerHTML = '';

    roomList.forEach((room) => {
      const card = document.createElement('div');
      const isFull = room.playerCount >= 4;
      const isPlaying = room.status === 'playing';
      const players = room.players || [];
      const amInRoom = !!myName && players.some(p => p && p.name === myName);

      card.className = `room-card ${isFull ? 'full' : ''} ${isPlaying ? 'playing' : ''}`;

      const dotClass = isPlaying ? 'playing' : (isFull ? 'full' : '');
      const posMap = {};
      players.forEach(p => { if (p && p.position) posMap[p.position] = p.name; });

      card.innerHTML = `
        <div class="room-status-dot ${dotClass}"></div>
        <div class="cross-grid">
          <div class="cross-cell pos-top ${posMap.top ? 'occupied' : ''}">${formatCrossName(posMap.top)}</div>
          <div class="cross-cell pos-left ${posMap.left ? 'occupied' : ''}">${formatCrossName(posMap.left)}</div>
          <div class="cross-cell pos-center">
            <div class="room-id-label">${room.id}</div>
            <div class="room-count-label">${room.playerCount}/4</div>
          </div>
          <div class="cross-cell pos-right ${posMap.right ? 'occupied' : ''}">${formatCrossName(posMap.right)}</div>
          <div class="cross-cell pos-bottom ${posMap.bottom ? 'occupied' : ''}">${formatCrossName(posMap.bottom)}</div>
        </div>`;

      if (amInRoom || (!amInRoom && !isFull && !isPlaying)) {
        const centerCell = card.querySelector('.pos-center');
        if (centerCell) {
          centerCell.classList.add('clickable');
          centerCell.style.cursor = 'pointer';
          centerCell.addEventListener('click', (e) => {
            e.stopPropagation();
            enterRoom(room.id);
          });
        }
      } else if (isPlaying && !amInRoom && room.allowSpectate !== false) {
        const specBtn = document.createElement('button');
        specBtn.type = 'button';
        specBtn.className = 'btn-rules';
        specBtn.style.cssText = 'position:absolute;bottom:6px;left:50%;transform:translateX(-50%);padding:3px 10px;font-size:11px;margin:0;z-index:5;white-space:nowrap;';
        specBtn.textContent = `👁️ 观战${room.spectatorCount > 0 ? ` (${room.spectatorCount})` : ''}`;
        specBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (typeof window.enterSpectateRoom === 'function') window.enterSpectateRoom('huolong', room.id);
        });
        card.style.position = 'relative';
        card.appendChild(specBtn);
      }

      grid.appendChild(card);
    });

    return grid.children.length > 0;
  }

  async function loadRooms() {
    const grid = document.getElementById('roomsGrid');
    if (!grid || grid.children.length > 0) return;
    try {
      const res = await authFetch('/api/lobby/huolong/rooms');
      const data = await res.json().catch(() => ({}));
      if (data.ok && data.rooms) {
        if (typeof window.renderRoomList === 'function') {
          window.renderRoomList(data.rooms);
        } else {
          renderRooms(data.rooms);
        }
      }
    } catch (_) {}
  }

  function start() {
    loadRooms();
    setTimeout(loadRooms, 600);
    setTimeout(loadRooms, 2000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
