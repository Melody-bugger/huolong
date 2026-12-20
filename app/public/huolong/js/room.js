// ===================== 房间等待页逻辑 =====================

const params = new URLSearchParams(location.search);
const roomId = parseInt(params.get('roomId')) || parseInt(sessionStorage.getItem('hl_room_id'));
let myName = '';
let myPosition = sessionStorage.getItem('hl_position') || 'bottom';
let isReady = false;

let currentPlayers = [];
let socket;
// 断线重连倒计时：playerName -> { timerId }
let disconnectCountdowns = {};
let displayToServerPos = { top: 'top', left: 'left', right: 'right', bottom: 'bottom' };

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

function addBotAt(position) {
  try {
    if (!getBotAccessEnabledFromSession()) {
      showNotification('机器人功能仅对 VIP 账号开放', 'error');
      return;
    }
    if (!socket) return;
    const serverPos = displayToServerPos[position];
    if (!serverPos) return;
    socket.send('addBotToSeat', { position: serverPos });
    showNotification(`正在给${position === 'top' ? '上家' : position === 'bottom' ? '下家' : position}添加机器人...`, 'info', 1500);
  } catch (_) {}
}

function removeBotAt(position) {
  try {
    if (!getBotAccessEnabledFromSession()) return;
    if (!socket) return;
    const serverPos = displayToServerPos[position];
    if (!serverPos) return;
    socket.send('removeBot', { position: serverPos });
    showNotification(`正在移除${position === 'top' ? '上家' : position === 'bottom' ? '下家' : position}的机器人...`, 'info', 1500);
  } catch (_) {}
}

window.addEventListener('DOMContentLoaded', () => {
  try { applyThemeFromUser(); } catch (_) {}
  try { applyCardStyleFromUser(); } catch (_) {}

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

  syncUserProfileFromServer(myName).then(() => {
    try { applyBotAccessUi(); } catch (_) {}
    try {
      if (typeof preloadCardStyleAssets === 'function') {
        preloadCardStyleAssets(getUserCardStyleMode());
      }
    } catch (_) {}
  }).catch(() => {
    try { applyBotAccessUi(); } catch (_) {}
    try {
      if (typeof preloadCardStyleAssets === 'function') {
        preloadCardStyleAssets(getUserCardStyleMode());
      }
    } catch (_) {}
  });

  if (!roomId) {
    redirectToLobby();
    return;
  }

  document.getElementById('roomTitle').textContent = `房间 #${roomId}`;
  document.getElementById('roomNumberDisplay').textContent = roomId;
  document.getElementById('selfNameDisplay').textContent = myName;

  socket = new GameSocket(onMessage, onOpen, onClose);
  socket.connect();

  window.addEventListener('beforeunload', () => {
    if (sessionStorage.getItem('hl_navigating_to_game') === '1') return;
    try {
      if (socket) socket.send('leaveRoom');
    } catch (_) {}
  });
});

function onOpen() {
  hideRoomReconnectOverlay();
  const name = getPlayerName() || myName;
  socket.send('identify', {
    playerId: getPlayerId(),
    name,
    roomId
  });
  socket.send('setPage', { page: 'room' });
}

function navigateToGamePage() {
  sessionStorage.setItem('hl_navigating_to_game', '1');
  try { socket.close(); } catch (_) {}
  authFetch('/api/roomAccess', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ game: 'huolong', roomId, target: 'game' })
  })
    .then(r => r.json().catch(() => ({})))
    .then(data => {
      if (data && data.ok === true && data.token) {
        location.href = `game.html?roomId=${roomId}&t=${encodeURIComponent(data.token)}`;
      } else {
        sessionStorage.removeItem('hl_navigating_to_game');
        location.href = '/login.html';
      }
    })
    .catch(() => {
      sessionStorage.removeItem('hl_navigating_to_game');
      location.href = '/login.html';
    });
}

function onClose() {
  showRoomReconnectOverlay();
}

function hideRoomReconnectOverlay() {
  const overlay = document.getElementById('reconnectOverlay');
  if (overlay) overlay.style.display = 'none';
}

function showRoomReconnectOverlay() {
  const overlay = document.getElementById('reconnectOverlay');
  if (overlay) overlay.style.display = 'flex';
}

function onMessage(msg) {
  switch (msg.type) {
    case 'connected':
      break;

    case 'identified':
      socket.send('joinRoom', {
        roomId,
        playerId: getPlayerId(),
        playerName: getPlayerName() || myName,
        desiredPosition: sessionStorage.getItem('hl_desired_pos') || undefined
      });
      break;

    case 'reconnected':
      hideRoomReconnectOverlay();
      if (msg.gameState) {
        showNotification('重连成功，正在恢复游戏...', 'success', 2000);
        sessionStorage.setItem('hl_position', msg.position);
        setTimeout(() => navigateToGamePage(), 500);
      } else if (msg.roomInfo) {
        myPosition = msg.position;
        sessionStorage.setItem('hl_position', msg.position);
        updateRoomDisplay(msg.roomInfo);
      }
      break;

    case 'joinedRoom':
      hideRoomReconnectOverlay();
      myPosition = msg.position;
      sessionStorage.setItem('hl_position', msg.position);
      sessionStorage.setItem('hl_room_id', msg.roomId);
      sessionStorage.removeItem('hl_desired_pos');
      updateRoomDisplay(msg.roomInfo);
      break;

    case 'playerJoined':
      showNotification(`${msg.playerName} 加入了房间`, 'success', 2000);
      updateRoomDisplay(msg.roomInfo);
      break;

    case 'playerLeft':
      showNotification(`${msg.playerName} 离开了房间`, 'info', 2000);
      updateRoomDisplay(msg.roomInfo);
      break;

    case 'readyUpdate':
      if (msg.ready) {
        showNotification(`${msg.playerName} 已准备`, 'success', 2000);
      } else {
        showNotification(`${msg.playerName} 取消准备`, 'info', 2000);
      }
      updateRoomDisplay(msg.roomInfo);
      break;

    case 'gameStarted':
      sessionStorage.setItem('hl_game_started', '1');
      showNotification('全员准备完毕，游戏开始！', 'success', 1500);
      setTimeout(() => navigateToGamePage(), 1000);
      break;

    case 'gameAborted':
      showNotification(msg.message, 'error', 3000);
      isReady = false;
      updateReadyButton();
      break;

    case 'forceReturnLobby':
      showNotification(msg.message, 'error', 5000);
      setTimeout(() => {
        sessionStorage.removeItem('hl_room_id');
        sessionStorage.removeItem('hl_position');
        socket.close();
        redirectToLobby();
      }, 3000);
      break;

    case 'playerReconnected':
      // 清除该玩家的断线倒计时
      if (disconnectCountdowns[msg.playerName]) {
        clearInterval(disconnectCountdowns[msg.playerName].timerId);
        delete disconnectCountdowns[msg.playerName];
      }
      showNotification(`${msg.playerName} 重新连接`, 'success', 2000);
      break;

    case 'playerDisconnected':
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

    case 'nameDuplicate':
      showNotification(msg.message, 'error', 5000);
      setTimeout(() => {
        const newName = prompt('昵称已被占用，请输入新的昵称：');
        if (newName && newName.trim()) {
          sessionStorage.setItem('hl_name', newName.trim());
          setPlayerName(newName.trim());
          location.reload();
        } else {
          sessionStorage.removeItem('hl_room_id');
          sessionStorage.removeItem('hl_position');
          sessionStorage.removeItem('hl_name');
          redirectToLobby();
        }
      }, 500);
      break;

    case 'forcedLogout':
      handleForcedLogoutRoom(msg);
      break;

    case 'error':
      showNotification(msg.message, 'error');
      break;
  }
}

function handleForcedLogoutRoom(msg) {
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

// ===================== 更新房间显示 =====================

function getRelativePositions(myPos) {
  const order = ['bottom', 'right', 'top', 'left'];
  const myIdx = order.indexOf(myPos);
  if (myIdx === -1) return { bottom: 'bottom', right: 'right', top: 'top', left: 'left' };
  const relMap = {};
  relMap[myPos] = 'bottom';
  relMap[order[(myIdx + 1) % 4]] = 'right';
  relMap[order[(myIdx + 2) % 4]] = 'top';
  relMap[order[(myIdx + 3) % 4]] = 'left';
  return relMap;
}

function updateRoomDisplay(roomInfo) {
  if (!roomInfo) return;

  currentPlayers = roomInfo.players || [];
  const count = currentPlayers.length;
  const readyCount = currentPlayers.filter(p => p.ready).length;

  document.getElementById('playerCountNum').textContent = count;

  const statusEl = document.getElementById('roomStatusText');
  if (count < 4) {
    statusEl.textContent = `还需 ${4 - count} 人加入...`;
  } else if (readyCount < 4) {
    statusEl.textContent = `${readyCount}/4 人已准备`;
  } else {
    statusEl.textContent = '全员准备，即将开始！';
  }

  for (let i = 0; i < 4; i++) {
    const dot = document.getElementById(`dot${i}`);
    if (dot) dot.className = `count-dot ${i < count ? 'filled' : ''}`;
  }

  const relPos = getRelativePositions(myPosition);

  // 反向映射：显示座位 -> 服务器座位（用于“给左家/上家/右家/下家”操作）
  displayToServerPos = { top: null, left: null, right: null, bottom: null };
  Object.keys(relPos).forEach(serverPos => {
    const disp = relPos[serverPos];
    if (disp) displayToServerPos[disp] = serverPos;
  });

  // 重置所有槽
  ['top', 'left', 'right', 'bottom'].forEach(slot => {
    if (slot === 'bottom') {
      document.getElementById('box-bottom').querySelector('.slot-name').textContent = myName;
      return;
    }
    const box = document.getElementById(`box-${slot}`);
    if (!box) return;
    box.className = 'player-card-box';
    box.querySelector('.player-avatar').textContent = '🪑';
    box.querySelector('.player-avatar').className = 'player-avatar empty-avatar';
    box.querySelector('.slot-name').textContent = '等待中...';
    box.querySelector('.slot-name').className = 'slot-name waiting-text';
  });

  // 填充玩家（包括自己的准备状态）
  currentPlayers.forEach(p => {
    const displaySlot = relPos[p.position];
    if (!displaySlot) return;

    const box = document.getElementById(`box-${displaySlot}`);
    if (!box) return;

    if (displaySlot === 'bottom') {
      if (p.ready) {
        box.classList.add('is-ready');
      } else {
        box.classList.remove('is-ready');
      }
      return;
    }

    box.className = `player-card-box occupied ${p.ready ? 'is-ready' : ''}`;
    const avatar = box.querySelector('.player-avatar');
    avatar.textContent = p.isBot ? '🤖' : getAvatarEmoji(p.name);
    avatar.className = 'player-avatar';
    const nameEl = box.querySelector('.slot-name');
    nameEl.textContent = p.name;
    nameEl.className = 'slot-name';
  });

  // 全员准备提示
  const allReadyTip = document.getElementById('allReadyTip');
  if (count === 4 && readyCount === 4) {
    allReadyTip.style.display = 'block';
  } else {
    allReadyTip.style.display = 'none';
  }

  // 队伍级别展示
  const teamDisplay = document.getElementById('teamLevelDisplay');
  if (teamDisplay && roomInfo.persistent) {
    const per = roomInfo.persistent;
    const tl = per.teamLevels;
    let html = `队伍A级别：<span style="color:var(--gold-light);font-weight:bold;">${tl[0]}</span>`;
    html += ` | 队伍B级别：<span style="color:var(--accent-strong, #d97706);font-weight:bold;">${tl[1]}</span>`;
    if (per.trumpSuit) {
      const sym = { spade: '♠', heart: '♥', diamond: '♦', club: '♣' };
      html += `<br>主花色：<span style="color:var(--gold-light);">${sym[per.trumpSuit] || ''} ${escHtml(per.trumpSuitName || '')}</span>`;
    }
    if (!per.isFirstGame && per.bankerIndex >= 0 && count === 4) {
      const bankerName = currentPlayers.find((_, i) => i === per.bankerIndex)?.name;
      if (bankerName) html += ` | 庄家：<span style="color:var(--gold-light);">${bankerName}</span>`;
    }
    teamDisplay.innerHTML = html;
  }

  // 机器人：按“显示座位（相对我）”添加/删除（仅 VIP 账号可见）
  if (!getBotAccessEnabledFromSession()) {
    const panel = document.getElementById('botSeatControls');
    if (panel) panel.style.display = 'none';
    return;
  }
  try { applyBotAccessUi(); } catch (_) {}
  const canEditBots = roomInfo.status !== 'playing';
  const byDisplayPos = {};
  currentPlayers.forEach(p => {
    if (!p || !p.position) return;
    const disp = relPos[p.position];
    if (disp) byDisplayPos[disp] = p;
  });
  ['top', 'left', 'right', 'bottom'].forEach(dispPos => {
    const addEl = document.getElementById(`botAdd-${dispPos}`);
    const remEl = document.getElementById(`botRemove-${dispPos}`);
    if (!addEl || !remEl) return;

    const pl = byDisplayPos[dispPos];
    if (!pl) {
      // 空座：可添加机器人
      addEl.disabled = !canEditBots;
      addEl.style.opacity = canEditBots ? '1' : '0.5';
      addEl.style.display = '';
      remEl.style.display = 'none';
      return;
    }

    if (pl.isBot) {
      // 已是机器人：显示“移除”
      addEl.disabled = true;
      addEl.style.opacity = '0.5';
      addEl.style.display = '';
      remEl.style.display = canEditBots ? '' : 'none';
      remEl.disabled = !canEditBots;
      remEl.style.opacity = canEditBots ? '1' : '0.5';
      return;
    }

    // 人类占座：不允许添加/删除
    addEl.disabled = true;
    addEl.style.opacity = '0.5';
    addEl.style.display = '';
    remEl.style.display = 'none';
  });
}

function getAvatarEmoji(name) {
  const emojis = ['😊', '😎', '🤩', '🥳', '😄', '🤗', '😁', '😆'];
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) & 0xffff;
  return emojis[hash % emojis.length];
}

// ===================== 准备/取消 =====================

function toggleReady() {
  isReady = !isReady;
  if (isReady) {
    socket.send('ready');
  } else {
    socket.send('cancelReady');
  }
  updateReadyButton();
}

function updateReadyButton() {
  const btn = document.getElementById('readyBtn');
  if (isReady) {
    btn.textContent = '取消准备';
    btn.classList.add('is-ready');
  } else {
    btn.textContent = '准　备';
    btn.classList.remove('is-ready');
  }
}

function leaveRoom() {
  socket.send('leaveRoom');
  sessionStorage.removeItem('hl_room_id');
  sessionStorage.removeItem('hl_position');
  sessionStorage.removeItem('hl_name');
  socket.close();
  redirectToLobby();
}

function copyInviteLink() {
  if (!roomId) return;
  const url = `${location.origin}/login.html?invite=huolong:${roomId}`;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url)
      .then(() => showNotification('已复制邀请链接，发给好友即可直达房间', 'success', 3000))
      .catch(() => prompt('请复制以下链接发送给好友：', url));
  } else {
    prompt('请复制以下链接发送给好友：', url);
  }
}
