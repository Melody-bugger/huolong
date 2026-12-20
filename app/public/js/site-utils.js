const SITE_TOKEN_KEY = 'site_token';
const SITE_TOKEN_PERSIST_KEY = 'site_token_persist';
const SITE_USER_PERSIST_KEY = 'site_user_persist';

let _siteNotifTimer = null;
function showNotification(msg, type = 'info', duration = 3000) {
  const el = document.getElementById('notification');
  if (!el) return;
  el.textContent = msg;
  el.className = `notification ${type}`;
  if (_siteNotifTimer) clearTimeout(_siteNotifTimer);
  _siteNotifTimer = setTimeout(() => {
    el.className = 'notification hidden';
    _siteNotifTimer = null;
  }, duration);
}

// ===================== 全站统一 4 套主题管理 =====================
function normalizeSiteTheme(mode) {
  const m = String(mode || '').trim().toLowerCase();
  if (m === 'light' || m === 'dark' || m === 'eye' || m === 'yellow') return m;
  return 'dark';
}

function getSiteTheme() {
  try {
    const u = getSiteUser();
    if (u && u.theme) return normalizeSiteTheme(u.theme);
  } catch (_) {}
  try {
    const attr = document.documentElement && document.documentElement.getAttribute('data-theme');
    if (attr) return normalizeSiteTheme(attr);
  } catch (_) {}
  return 'dark';
}

function applySiteTheme(mode) {
  const m = mode !== undefined && mode !== null && mode !== ''
    ? normalizeSiteTheme(mode)
    : getSiteTheme();
  try {
    if (document.documentElement) {
      document.documentElement.setAttribute('data-theme', m);
    }
    if (document.body) {
      document.body.setAttribute('data-theme', m);
      document.body.classList.remove('theme-light', 'theme-dark', 'theme-eye', 'theme-yellow');
      document.body.classList.add('theme-' + m);
    }
  } catch (_) {}
  return m;
}

window.getSiteTheme = getSiteTheme;
window.applySiteTheme = applySiteTheme;
try { applySiteTheme(); } catch (_) {}

function getSiteToken() {
  const s = sessionStorage.getItem(SITE_TOKEN_KEY);
  if (s) return s;
  // 手机端兼容：切后台导致 sessionStorage 丢失时从 localStorage 恢复
  try {
    const p = localStorage.getItem(SITE_TOKEN_PERSIST_KEY);
    if (p) {
      // 跨账号防护：核对 sessionStorage 与 localStorage 的用户名是否一致
      const sessionUserRaw = sessionStorage.getItem('site_user');
      const persistUserRaw = localStorage.getItem(SITE_USER_PERSIST_KEY);
      if (sessionUserRaw && persistUserRaw) {
        let suName = '';
        let puName = '';
        try { suName = (JSON.parse(sessionUserRaw) || {}).username || ''; } catch (_) {}
        try { puName = (JSON.parse(persistUserRaw) || {}).username || ''; } catch (_) {}
        if (suName && puName && suName !== puName) {
          return '';
        }
      }
      sessionStorage.setItem(SITE_TOKEN_KEY, p);
      return p;
    }
  } catch (_) {}
  return '';
}

function setSiteToken(token) {
  if (!token) return;
  const val = String(token);
  sessionStorage.setItem(SITE_TOKEN_KEY, val);
  try { localStorage.setItem(SITE_TOKEN_PERSIST_KEY, val); } catch (_) {}
}

function clearSiteToken() {
  sessionStorage.removeItem(SITE_TOKEN_KEY);
  try { localStorage.removeItem(SITE_TOKEN_PERSIST_KEY); } catch (_) {}
}

function authHeaders(extra) {
  const headers = { ...(extra || {}) };
  const token = getSiteToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function authFetch(url, options = {}) {
  const opts = { ...options, credentials: 'include' };
  opts.headers = authHeaders(options.headers);
  return fetch(url, opts);
}

function buildAuthWsUrl(path) {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const token = getSiteToken();
  let url = `${protocol}//${location.host}${path}`;
  if (token) {
    url += (url.includes('?') ? '&' : '?') + `token=${encodeURIComponent(token)}`;
  }
  return url;
}

function getSiteUser() {
  try {
    const raw = sessionStorage.getItem('site_user');
    if (raw) return JSON.parse(raw);
    const persist = localStorage.getItem(SITE_USER_PERSIST_KEY);
    if (persist) {
      sessionStorage.setItem('site_user', persist);
      return JSON.parse(persist);
    }
    return null;
  } catch (_) {
    return null;
  }
}

function setSiteUser(user) {
  const raw = JSON.stringify(user);
  sessionStorage.setItem('site_user', raw);
  try { localStorage.setItem(SITE_USER_PERSIST_KEY, raw); } catch (_) {}
}

function clearSiteUser() {
  sessionStorage.removeItem('site_user');
  try { localStorage.removeItem(SITE_USER_PERSIST_KEY); } catch (_) {}
  clearSiteToken();
}

function showGamePicker(user) {
  const tryShow = () => {
    const el = document.getElementById('gamePicker');
    const welcome = document.getElementById('pickerWelcome');
    
    if (!el) {
      console.warn('[游戏选择器] 元素未找到，100ms 后重试');
      setTimeout(tryShow, 100);
      return;
    }
    
    // 验证 token 状态
    const token = getSiteToken();
    console.log('[游戏选择器] token 状态:', token ? '存在' : '缺失');
    if (!token) {
      console.error('[游戏选择器] token 缺失，用户可能需要重新登录');
    }
    
    if (welcome && user) {
      const vipTag = user.vip ? ' · 👑VIP' : '';
      const rankHtml = typeof renderRankBadge === 'function' ? ` ${renderRankBadge(user.rank || user.score || 0)}` : '';
      welcome.innerHTML = `欢迎，${escapeHtml(user.username)}${vipTag}${rankHtml} · 积分 ${Number(user.score) || 0}`;
    }

    // 按服务端配置渲染已启用游戏（全员开放进入）
    const enabled = Array.isArray(user && user.enabledGames) ? user.enabledGames : ['huolong', 'gomoku', 'xiangqi', 'go'];
    el.querySelectorAll('.picker-card[data-game]').forEach((card) => {
      const g = card.getAttribute('data-game');
      card.style.display = enabled.includes(g) ? '' : 'none';
    });

    el.classList.add('show');
    if (typeof refreshCheckinBadge === 'function') refreshCheckinBadge();
    console.log('[游戏选择器] 已显示');
  };
  
  // 确保 DOM 准备好
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', tryShow);
  } else {
    tryShow();
  }
}

function hideGamePicker() {
  const el = document.getElementById('gamePicker');
  if (el) el.classList.remove('show');
}

async function redirectToActiveRoom(game, roomId, target) {
  const page = target === 'game' ? 'game.html' : 'room.html';
  const res = await authFetch('/api/roomAccess', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ game, roomId, target: target || 'room' })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok || !data.token) {
    throw new Error(data.message || '无法进入房间');
  }
  if (game === 'huolong') {
    sessionStorage.setItem('hl_room_id', roomId);
    location.href = `/${game}/${page}?roomId=${roomId}&t=${encodeURIComponent(data.token)}`;
  } else {
    sessionStorage.setItem('gk_room_id', roomId);
    location.href = `/${game}/${page}?roomId=${roomId}&t=${encodeURIComponent(data.token)}`;
  }
}

async function tryReconnectAfterLogin(username) {
  const rs = await authFetch('/api/reconnectState', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username })
  });
  const rsData = await rs.json().catch(() => ({}));
  if (!rsData.ok || !rsData.canReconnect || !rsData.game || !rsData.roomId) return false;
  const target = rsData.target || (rsData.status === 'playing' ? 'game' : 'room');
  await redirectToActiveRoom(rsData.game, rsData.roomId, target);
  return true;
}

function enterGame(game) {
  const token = getSiteToken();
  console.log('[enterGame] 准备进入游戏:', game, '当前 token:', token ? '存在' : '缺失');
  
  if (!token) {
    console.error('[enterGame] token 缺失，可能是 sessionStorage 丢失');
    showNotification('登录状态丢失，请重新登录', 'error');
    setTimeout(() => { location.href = '/login.html'; }, 1500);
    return;
  }
  
  authFetch('/api/roomAccess', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ game, target: 'home' })
  })
    .then(r => {
      console.log('[enterGame] roomAccess 响应状态:', r.status);
      return r.json();
    })
    .then(data => {
      console.log('[enterGame] roomAccess 响应数据:', data);
      if (data.ok && data.token) {
        // 令牌已通过 sessionStorage + localStorage 持久化，不再通过 URL 暴露登录 token
        const targetUrl = `/${game}/index.html?t=${encodeURIComponent(data.token)}`;
        location.href = targetUrl;
      } else {
        console.error('[enterGame] 进入失败:', data.message);
        showNotification(data.message || '进入失败', 'error');
      }
    })
    .catch(err => {
      console.error('[enterGame] 网络错误:', err);
      showNotification('网络错误', 'error');
    });
}

function applyBotAccessUi() {
  const enabled = typeof getBotAccessEnabledFromSession === 'function'
    && getBotAccessEnabledFromSession();
  const panel = document.getElementById('botSeatControls');
  if (panel) panel.style.display = enabled ? '' : 'none';
}

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ===================== 全站段位徽章工具 =====================
const SCORE_RANK_TIERS = [
  { min: 2000, level: 6, name: '一代龙王', icon: '🐉' },
  { min: 1000, level: 5, name: '牌坛宗师', icon: '👑' },
  { min: 500,  level: 4, name: '攉龙大师', icon: '🔥' },
  { min: 200,  level: 3, name: '升级能手', icon: '⭐' },
  { min: 50,   level: 2, name: '牌桌新秀', icon: '🃏' },
  { min: -Infinity, level: 1, name: '初出茅庐', icon: '🌱' }
];

function getScoreRank(score) {
  const s = Number(score);
  const val = Number.isFinite(s) ? s : 0;
  for (let i = 0; i < SCORE_RANK_TIERS.length; i++) {
    if (val >= SCORE_RANK_TIERS[i].min) return SCORE_RANK_TIERS[i];
  }
  return SCORE_RANK_TIERS[SCORE_RANK_TIERS.length - 1];
}

function renderRankBadge(rankOrScore) {
  let tier = null;
  if (rankOrScore && typeof rankOrScore === 'object') {
    const label = rankOrScore.name || rankOrScore.label || rankOrScore.title;
    tier = SCORE_RANK_TIERS.find(t => t.name === label) || getScoreRank(rankOrScore.score ?? rankOrScore.min ?? 0);
    if (label && tier.name !== label) {
      tier = {
        ...tier,
        name: String(label),
        icon: rankOrScore.icon || tier.icon
      };
    }
  } else if (typeof rankOrScore === 'string' && isNaN(Number(rankOrScore))) {
    tier = SCORE_RANK_TIERS.find(t => t.name === rankOrScore) || SCORE_RANK_TIERS[SCORE_RANK_TIERS.length - 1];
  } else {
    tier = getScoreRank(rankOrScore);
  }
  return `<span class="site-rank-badge rank-lv-${tier.level}" title="段位：${escapeHtml(tier.name)}">${tier.icon} ${escapeHtml(tier.name)}</span>`;
}

function getVipEnabledFromSession() {
  try {
    const u = getSiteUser();
    return !!(u && u.vip === true);
  } catch (_) {
    return false;
  }
}

function getAdminEnabledFromSession() {
  try {
    const u = getSiteUser();
    return !!(u && (u.role === 'superadmin' || u.role === 'admin' || u.isAdmin === true));
  } catch (_) {
    return false;
  }
}

function getSuperAdminEnabledFromSession() {
  try {
    const u = getSiteUser();
    return !!(u && (u.role === 'superadmin' || u.isSuperAdmin === true));
  } catch (_) {
    return false;
  }
}

function refreshBoardVipAccess(onChange) {
  const initial = getVipEnabledFromSession();
  if (typeof onChange === 'function') onChange(initial);
  authFetch('/api/profile')
    .then(r => r.json())
    .then(data => {
      if (data && data.ok && data.user) {
        setSiteUser(data.user);
        if (typeof onChange === 'function') onChange(data.user.vip === true);
      }
    })
    .catch(() => {});
  return initial;
}

function getBotAccessEnabledFromSession() {
  return getVipEnabledFromSession();
}

async function ensureSiteToken() {
  return getSiteToken() || '';
}

async function siteLogout() {
  try { await authFetch('/api/logout', { method: 'POST' }); } catch (_) {}
  clearSiteUser();
  hideGamePicker();
  showNotification('已退出登录', 'info');
}


// ===================== 棋类前端公共工具工厂 =====================
function initBoardGameUtils({ game, prefix, cap, socketName }) {
  function clearAuth() {
    sessionStorage.removeItem('site_user');
    if (typeof clearSiteToken === 'function') clearSiteToken();
  }

  function showGameNotification(message, type = 'info', duration = 3000) {
    const el = document.getElementById('notification');
    if (!el) return;
    el.textContent = message;
    el.className = `notification ${type}`;
    el.classList.remove('hidden');
    clearTimeout(showGameNotification._timer);
    showGameNotification._timer = setTimeout(() => el.classList.add('hidden'), duration);
  }

  function getPlayerId() {
    const key = `${prefix}_player_id`;
    let id = sessionStorage.getItem(key);
    if (!id) {
      id = 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      sessionStorage.setItem(key, id);
    }
    return id;
  }

  function getPlayerName() {
    try {
      const raw = sessionStorage.getItem('site_user');
      if (raw) {
        const u = JSON.parse(raw);
        if (u && u.username) return u.username;
      }
    } catch (_) {}
    return sessionStorage.getItem(`${prefix}_name`) || '';
  }

  function applyTheme() {
    applySiteTheme();
  }

  async function syncProfile(username) {
    const fetchFn = typeof authFetch === 'function' ? authFetch : fetch;
    const opts = typeof authFetch === 'function' ? {} : { credentials: 'include' };
    const res = await fetchFn(`${window.GK_API}/profile?username=${encodeURIComponent(username)}`, opts);
    const data = await res.json();
    if (data.ok && data.user) {
      if (typeof setSiteUser === 'function') setSiteUser(data.user);
      else sessionStorage.setItem('site_user', JSON.stringify(data.user));
      return data.user;
    }
    return null;
  }

  class BoardGameSocket {
    constructor(onMessage, onOpen, onClose) {
      this._onMessage = onMessage;
      this._onOpen = onOpen;
      this._onClose = onClose;
      this._ws = null;
      this._closed = false;
      this._retryCount = 0;
      this._maxRetries = 20;
      this._hbTimer = null;
      this._hbMiss = 0;
      this._reconnectTimer = null;
      this._connectedOnce = false;
    }

    connect() {
      if (this._closed) return;
      if (this._reconnectTimer) {
        clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
      }

      const prev = this._ws;
      if (prev) {
        prev.onopen = null;
        prev.onmessage = null;
        prev.onerror = null;
        prev.onclose = null;
        try {
          if (prev.readyState === WebSocket.OPEN || prev.readyState === WebSocket.CONNECTING) {
            prev.close();
          }
        } catch (_) {}
      }

      const openWs = () => {
        const url = typeof buildAuthWsUrl === 'function'
          ? buildAuthWsUrl(window.GK_WS)
          : `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${window.GK_WS}`;
        const ws = new WebSocket(url);
        this._ws = ws;

        ws.onopen = () => {
          if (this._ws !== ws || this._closed) return;
          this._connectedOnce = true;
          this._retryCount = 0;
          this._startHeartbeat();
          if (this._onOpen) this._onOpen();
        };

        ws.onmessage = (e) => {
          if (this._ws !== ws) return;
          try {
            const msg = JSON.parse(e.data);
            if (msg && msg.type === 'clientPong') {
              this._hbMiss = 0;
              return;
            }
            if (msg && msg.type === 'forcedLogout') {
              this._closed = true;
              this._stopHeartbeat();
              if (this._reconnectTimer) {
                clearTimeout(this._reconnectTimer);
                this._reconnectTimer = null;
              }
              if (this._onMessage) this._onMessage(msg);
              try { ws.close(); } catch (_) {}
              return;
            }
            if (msg && (msg.type === 'friendInvite' || msg.type === 'friendInviteResult' || msg.type === 'friendNotice')) {
              if (typeof window.handleFriendWsMessage === 'function') window.handleFriendWsMessage(msg);
              return;
            }
            if (this._onMessage) this._onMessage(msg);
          } catch (_) {}
        };

        ws.onclose = () => {
          if (this._ws !== ws) return;
          this._stopHeartbeat();
          if (!this._closed) {
            if (this._connectedOnce && this._onClose) this._onClose();
            if (this._retryCount < this._maxRetries) {
              this._retryCount++;
              const delay = Math.min(3000, 500 * this._retryCount);
              this._reconnectTimer = setTimeout(() => this.connect(), delay);
            }
          }
        };
      };

      if (typeof ensureSiteToken === 'function') {
        ensureSiteToken().finally(openWs);
      } else {
        openWs();
      }
    }

    _startHeartbeat() {
      this._hbMiss = 0;
      if (this._hbTimer) clearInterval(this._hbTimer);
      this._hbTimer = setInterval(() => {
        if (this._closed) return;
        const ok = this.send('clientPing');
        if (!ok) this._hbMiss++;
        if (this._hbMiss >= 3) {
          this._closed = true;
          location.href = '/login.html';
        }
      }, 20000);
    }

    _stopHeartbeat() {
      if (this._hbTimer) clearInterval(this._hbTimer);
      this._hbTimer = null;
    }

    send(type, data = {}) {
      if (!this._ws || this._ws.readyState !== WebSocket.OPEN) return false;
      this._ws.send(JSON.stringify({ type, ...data }));
      return true;
    }

    close() {
      this._closed = true;
      if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
      this._stopHeartbeat();
      if (this._ws) {
        const ws = this._ws;
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try { ws.close(); } catch (_) {}
        this._ws = null;
      }
    }
  }

  function goHome() {
    const fetchFn = typeof authFetch === 'function' ? authFetch : fetch;
    fetchFn(`${window.GK_API}/roomAccess`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: typeof authFetch === 'function' ? undefined : 'include',
      body: JSON.stringify({ game, target: 'home' })
    })
      .then(r => r.json())
      .then(data => {
        if (data.ok && data.token) {
          location.href = `/${game}/index.html?t=${encodeURIComponent(data.token)}`;
        } else {
          location.href = '/login.html';
        }
      })
      .catch(() => { location.href = '/login.html'; });
  }

  window[`${prefix}ClearAuth`] = clearAuth;
  window[`${prefix}ShowNotification`] = showGameNotification;
  window[`get${cap}PlayerId`] = getPlayerId;
  window[`get${cap}PlayerName`] = getPlayerName;
  window[`apply${cap}Theme`] = applyTheme;
  window[`sync${cap}Profile`] = syncProfile;
  window[socketName] = BoardGameSocket;
  window[`${prefix}GoHome`] = goHome;
}


// ===================== 棋类大厅公共逻辑工厂 =====================
function initBoardGameHome({ game, prefix, cap, socketName, seats, selectErrorMsg, onSocketOpen, engineConfig }) {
  const clearAuth = () => window[`${prefix}ClearAuth`]();
  const notify = (msg, type, dur) => window[`${prefix}ShowNotification`](msg, type, dur);
  const getPid = () => window[`get${cap}PlayerId`]();
  const getPName = () => window[`get${cap}PlayerName`]();
  const applyTheme = () => window[`apply${cap}Theme`]();
  const syncProfile = (u) => window[`sync${cap}Profile`](u);
  const SocketClass = window[socketName];
  const validPositions = seats.map(s => s.pos);

  (function ensureLoggedIn() {
    try {
      const params = new URLSearchParams(location.search);
      const siteToken = params.get('st');
      if (siteToken) {
        setSiteToken(siteToken);
        const t = params.get('t');
        const cleanUrl = t ? `${location.pathname}?t=${encodeURIComponent(t)}` : location.pathname;
        history.replaceState(null, '', cleanUrl);
      }
      const raw = sessionStorage.getItem('site_user');
      if (!raw) { location.href = '/login.html'; return; }
      const info = JSON.parse(raw);
      if (!info || !info.username) { location.href = '/login.html'; }
    } catch (_) {
      location.href = '/login.html';
    }
  })();

  const socket = new SocketClass(onMessage, onOpen);
  const startSocket = () => socket.connect();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startSocket);
  } else {
    startSocket();
  }

  function onOpen() {
    socket.send('identify', { playerId: getPid(), name: getPName() });
    socket.send('setPage', { page: 'home' });
    socket.send('getRooms');
    if (typeof onSocketOpen === 'function') onSocketOpen(socket);
  }

  function onMessage(msg) {
    if ((msg.type === 'connected' || msg.type === 'identified' || msg.type === 'roomListUpdate') && msg.rooms) {
      renderRooms(msg.rooms);
    }
    if (msg.type === 'reconnected') {
      const roomId = msg.roomInfo && msg.roomInfo.id;
      if (!roomId) return;
      const target = msg.gameState ? 'game' : 'room';
      notify(target === 'game' ? '检测到进行中的对局，正在恢复...' : '检测到您仍在房间内，正在返回...', 'success', 2000);
      redirectToActiveRoom(game, roomId, target).catch((e) => {
        notify(e.message || '无法返回房间', 'error');
      });
      return;
    }
    if (msg.type === 'error') {
      if (msg.message && (msg.message.includes('未登录') || msg.message.includes('重新登录'))) {
        clearAuth();
        location.href = '/login.html?blockAutoHome=1';
        return;
      }
      notify(msg.message, 'error');
      return;
    }
    if (msg.type === 'forcedLogout') {
      notify(msg.reason || '已退出登录', 'error', 4000);
      clearAuth();
      sessionStorage.removeItem(`${prefix}_room_id`);
      sessionStorage.removeItem(`${prefix}_preferred_position`);
      try { socket.close(); } catch (_) {}
      setTimeout(() => { location.href = '/login.html'; }, 500);
    }
  }

  function seatLabel(player) {
    if (!player) return '空位';
    const tag = player.isBot ? '🤖' : '';
    const me = player.name === getPName() ? ' · 我' : '';
    return `${tag}${escapeHtml(player.name)}${me}`;
  }

  function canPickSeat(r, position, myName) {
    const playing = r.status === 'playing';
    const players = r.players || [];
    const occupant = players.find(p => p && p.position === position);
    const myPlayer = myName ? players.find(p => p && p.name === myName) : null;
    const myPos = myPlayer && myPlayer.position;
    if (playing) return !!myPos && myPos === position;
    if (!occupant) return true;
    return myPos === position;
  }

  let latestRooms = [];
  let roomFilter = 'all';

  function renderRooms(rooms) {
    const grid = document.getElementById('roomsGrid');
    if (!grid || !Array.isArray(rooms)) return;
    latestRooms = rooms;
    const myName = getPName();

    const filtered = roomFilter === 'joinable'
      ? rooms.filter(r => {
          const players = r.players || [];
          const amInRoom = !!myName && players.some(p => p && p.name === myName);
          return amInRoom || (r.status !== 'playing' && (r.playerCount || 0) < 2);
        })
      : rooms;

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="board-empty-rooms">暂无可加入的空闲房间
        <button type="button" class="board-filter-btn" onclick="setBoardRoomFilter('all')">查看全部房间</button>
      </div>`;
      return;
    }

    grid.innerHTML = filtered.map(r => {
      const playing = r.status === 'playing';
      const amInRoom = !!myName && (r.players || []).some(p => p && p.name === myName);
      const statusText = playing ? '对局中' : `${r.playerCount || 0}/2 人`;
      const seatBtns = seats.map(s => {
        const occ = (r.players || []).find(p => p && p.position === s.pos);
        const disabled = !canPickSeat(r, s.pos, myName);
        const title = disabled
          ? (playing ? '对局中' : s.fullText)
          : (occ ? seatLabel(occ) : s.enterText);
        return `<button type="button" class="seat-pick seat-${s.pos} ${disabled ? 'disabled' : ''}"
          title="${title}"
          ${disabled ? 'disabled' : `onclick="enterRoom(${r.id}, '${s.pos}')"`}>
          <span class="seat-char">${s.char}</span>
          <span class="seat-name">${occ ? seatLabel(occ) : '空'}</span>
        </button>`;
      }).join('');

      const spectateBtn = (playing && !amInRoom && r.allowSpectate !== false)
        ? `<button type="button" class="sf-btn" style="margin-top:8px;width:100%;" onclick="enterSpectateRoom('${game}', ${r.id})">👁️ 观战${r.spectatorCount > 0 ? ` (${r.spectatorCount})` : ''}</button>`
        : '';

      return `<div class="room-card">
        <div class="room-num">#${r.id}</div>
        <div class="room-status">${statusText}${amInRoom ? ' · 我在' : ''}${r.spectatorCount > 0 ? ` · 👁${r.spectatorCount}` : ''}</div>
        <div class="room-seats">${seatBtns}</div>
        ${spectateBtn}
      </div>`;
    }).join('');
  }

  function setBoardRoomFilter(mode) {
    roomFilter = mode === 'joinable' ? 'joinable' : 'all';
    document.querySelectorAll('.board-filter-btn[data-room-filter]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.roomFilter === roomFilter);
    });
    if (latestRooms.length > 0) renderRooms(latestRooms);
  }

  function quickMatchBoardRoom() {
    if (!Array.isArray(latestRooms) || latestRooms.length === 0) {
      notify('正在加载房间列表，请稍候...', 'info');
      return;
    }
    const myName = getPName();
    if (myName) {
      const myRoom = latestRooms.find(r => (r.players || []).some(p => p && p.name === myName));
      if (myRoom) {
        const me = (myRoom.players || []).find(p => p && p.name === myName);
        enterRoom(myRoom.id, (me && me.position) || seats[0].pos);
        return;
      }
    }
    const oneWaiting = latestRooms.find(r => r.status !== 'playing' && (r.playerCount || 0) === 1);
    if (oneWaiting) {
      const taken = new Set((oneWaiting.players || []).map(p => p && p.position));
      const freeSeat = seats.find(s => !taken.has(s.pos));
      if (freeSeat) {
        enterRoom(oneWaiting.id, freeSeat.pos);
        return;
      }
    }
    const emptyRoom = latestRooms.find(r => r.status !== 'playing' && (r.playerCount || 0) === 0);
    if (emptyRoom) {
      const redSeat = seats.find(s => s.pos === 'red');
      enterRoom(emptyRoom.id, (redSeat || seats[0]).pos);
      return;
    }
    notify('当前暂无空闲房间，请稍后再试', 'info');
  }

  async function loadRoomsFallback() {
    const grid = document.getElementById('roomsGrid');
    if (!grid || grid.children.length > 0) return;
    try {
      const res = await authFetch(`/api/lobby/${game}/rooms`);
      const data = await res.json().catch(() => ({}));
      if (data.ok && data.rooms) renderRooms(data.rooms);
    } catch (_) {}
  }

  function enterRoom(roomId, position) {
    if (!validPositions.includes(position)) {
      notify(selectErrorMsg || '请选择有效席位', 'error');
      return;
    }
    authFetch(`${window.GK_API}/roomAccess`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ game, roomId, target: 'room' })
    })
      .then(r => r.json())
      .then(data => {
        if (data.ok && data.token) {
          sessionStorage.setItem(`${prefix}_room_id`, roomId);
          sessionStorage.setItem(`${prefix}_preferred_position`, position);
          location.href = `/${game}/room.html?roomId=${roomId}&t=${encodeURIComponent(data.token)}`;
        } else {
          notify(data.message || '无法进入房间', 'error');
        }
      })
      .catch(() => notify('网络错误', 'error'));
  }

  async function logout() {
    try { await authFetch(`${window.GK_API}/logout`, { method: 'POST' }); } catch (_) {}
    clearAuth();
    sessionStorage.removeItem(`${prefix}_preferred_position`);
    location.href = '/login.html';
  }

  let engineConfigLoaded = false;

  async function syncHomeEnginePanel() {
    if (!engineConfig) return;
    const panel = document.getElementById('adminEnginePanel');
    const isSuper = typeof getSuperAdminEnabledFromSession === 'function' && getSuperAdminEnabledFromSession();
    if (panel) panel.style.display = isSuper ? '' : 'none';
    if (!isSuper || engineConfigLoaded) return;
    engineConfigLoaded = true;
    try {
      const res = await authFetch(`${window.GK_API}${engineConfig.apiPath}`);
      const data = await res.json();
      if (data.ok && data.config) {
        engineConfig.fields.forEach(f => {
          const input = document.getElementById(f.id);
          if (input) input.value = data.config[f.key] ?? f.fallback;
        });
      }
    } catch (_) {}
  }

  async function saveHomeEngineConfig(presetLabel) {
    if (!engineConfig || !getSuperAdminEnabledFromSession()) return;
    const payload = {};
    for (const f of engineConfig.fields) {
      const input = document.getElementById(f.id);
      const val = parseInt(input && input.value, 10);
      if (!Number.isFinite(val)) {
        notify(`请输入有效的${f.label || f.key}`, 'error');
        return;
      }
      if (f.min != null && val < f.min || f.max != null && val > f.max) {
        notify(`${f.label || f.key}必须在 ${f.min}-${f.max} 之间`, 'error');
        return;
      }
      payload[f.key] = val;
    }
    try {
      const res = await authFetch(`${window.GK_API}${engineConfig.apiPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.ok) {
        notify(presetLabel ? `已应用 ${presetLabel} 配置` : '引擎配置已保存', 'success', 2000);
      } else {
        notify(data.message || '配置保存失败', 'error');
      }
    } catch (_) {
      notify('配置保存失败', 'error');
    }
  }

  function applyHomeEnginePreset(presetKey) {
    if (!engineConfig || !engineConfig.presets || !engineConfig.presets[presetKey]) return;
    const p = engineConfig.presets[presetKey];
    engineConfig.fields.forEach(f => {
      const input = document.getElementById(f.id);
      if (input && p[f.key] !== undefined) input.value = p[f.key];
    });
    saveHomeEngineConfig(p.label);
  }

  window.addEventListener('DOMContentLoaded', () => {
    applyTheme();
    syncHomeEnginePanel();
    const raw = sessionStorage.getItem('site_user');
    if (raw) {
      const u = JSON.parse(raw);
      document.getElementById('currentName').textContent = `当前用户：${u.username}`;
      document.getElementById('currentScore').textContent = `积分：${u.score || 0}`;
      syncProfile(u.username).then((profile) => {
        if (profile) {
          document.getElementById('currentScore').textContent = `积分：${profile.score || 0}`;
        }
        syncHomeEnginePanel();
      }).catch(() => {});
    }
    loadRoomsFallback();
    setTimeout(loadRoomsFallback, 800);
    setTimeout(loadRoomsFallback, 2500);
  });

  window.enterRoom = enterRoom;
  window.logout = logout;
  window.setBoardRoomFilter = setBoardRoomFilter;
  window.quickMatchBoardRoom = quickMatchBoardRoom;
  if (engineConfig) {
    window.saveHomeEngineConfig = () => saveHomeEngineConfig();
    window.applyHomeEnginePreset = applyHomeEnginePreset;
  }
  return { socket, renderRooms };
}

// ===================== 棋类房间公共逻辑工厂 =====================
function initBoardGameRoom({ game, prefix, cap, socketName, seats }) {
  const clearAuth = () => window[`${prefix}ClearAuth`]();
  const notify = (msg, type, dur) => window[`${prefix}ShowNotification`](msg, type, dur);
  const getPid = () => window[`get${cap}PlayerId`]();
  const getPName = () => window[`get${cap}PlayerName`]();
  const applyTheme = () => window[`apply${cap}Theme`]();
  const syncProfile = (u) => window[`sync${cap}Profile`](u);
  const goHome = () => window[`${prefix}GoHome`]();
  const SocketClass = window[socketName];

  const params = new URLSearchParams(location.search);
  const roomId = parseInt(params.get('roomId')) || parseInt(sessionStorage.getItem(`${prefix}_room_id`));
  const myName = getPName();
  const seatLabelMap = Object.fromEntries(seats.map(s => [s.pos, s.label]));
  let socket;
  let isReady = false;
  let lastRoomInfo = null;
  const disconnectCountdowns = {};

  function redirectLobby() {
    goHome();
  }

  function hideReconnectOverlay() {
    const overlay = document.getElementById('reconnectOverlay');
    if (overlay) overlay.style.display = 'none';
  }

  function showReconnectOverlay() {
    const overlay = document.getElementById('reconnectOverlay');
    if (overlay) overlay.style.display = 'flex';
  }

  window.addEventListener('DOMContentLoaded', () => {
    applyTheme();
    if (!roomId) return redirectLobby();
    document.getElementById('roomTitle').textContent = `房间 #${roomId}`;
    document.getElementById('selfName').textContent = myName;

    syncProfile(myName).then((profile) => {
      if (profile && lastRoomInfo) updateSeats(lastRoomInfo);
    }).catch(() => {});

    socket = new SocketClass(onMessage, onOpen, onClose);
    socket.connect();

    window.addEventListener('beforeunload', () => {
      if (sessionStorage.getItem(`${prefix}_navigating_to_game`) === '1') return;
      try { socket.send('leaveRoom'); } catch (_) {}
    });
  });

  function onOpen() {
    hideReconnectOverlay();
    socket.send('identify', { playerId: getPid(), name: myName, roomId });
    socket.send('setPage', { page: 'room' });
  }

  function onClose() {
    showReconnectOverlay();
  }

  function onMessage(msg) {
    switch (msg.type) {
      case 'identified':
        socket.send('joinRoom', {
          roomId,
          playerId: getPid(),
          playerName: myName,
          position: sessionStorage.getItem(`${prefix}_preferred_position`) || undefined
        });
        break;
      case 'joinedRoom':
        hideReconnectOverlay();
        sessionStorage.setItem(`${prefix}_room_id`, roomId);
        if (msg.roomInfo) updateSeats(msg.roomInfo);
        break;
      case 'playerJoined':
      case 'playerLeft':
      case 'readyUpdate':
        hideReconnectOverlay();
        if (msg.roomInfo) updateSeats(msg.roomInfo);
        break;
      case 'gameStarted':
        goGame();
        break;
      case 'reconnected':
        hideReconnectOverlay();
        if (msg.gameState) {
          notify('重连成功，正在恢复对局...', 'success', 2000);
          setTimeout(() => goGame(), 500);
        } else if (msg.roomInfo) {
          updateSeats(msg.roomInfo);
        }
        break;
      case 'gameAborted':
        notify(msg.message, 'error', 3000);
        isReady = false;
        document.getElementById('readyBtn').textContent = '准备';
        if (msg.roomInfo) updateSeats(msg.roomInfo);
        break;
      case 'forceReturnLobby':
        notify(msg.message, 'error', 5000);
        setTimeout(() => {
          sessionStorage.removeItem(`${prefix}_room_id`);
          socket.close();
          goHome();
        }, 3000);
        break;
      case 'playerReconnected':
        if (disconnectCountdowns[msg.playerName]) {
          clearInterval(disconnectCountdowns[msg.playerName].timerId);
          delete disconnectCountdowns[msg.playerName];
        }
        notify(`${msg.playerName} 重新连接`, 'success', 2000);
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
              notify(`${name} 断线超时，座位将被释放或本局结束`, 'error', 4000);
              return;
            }
            notify(`${name} 已断开连接，等待重连（${remain}秒）`, 'error', 1200);
            remain--;
          };
          tick();
          const id = setInterval(tick, 1000);
          disconnectCountdowns[name] = { timerId: id };
        })(msg.playerName);
        break;
      case 'nameDuplicate':
        notify(msg.message, 'error', 5000);
        setTimeout(() => {
          sessionStorage.removeItem(`${prefix}_room_id`);
          goHome();
        }, 1500);
        break;
      case 'forcedLogout':
        notify(msg.reason || '已退出登录', 'error', 4000);
        clearAuth();
        sessionStorage.removeItem(`${prefix}_room_id`);
        try { socket.close(); } catch (_) {}
        setTimeout(() => { location.href = '/login.html'; }, 500);
        break;
      case 'error':
        notify(msg.message, 'error');
        break;
    }
  }

  function updateSeats(info) {
    lastRoomInfo = info;
    seats.forEach(s => {
      const p = info.players.find(x => x.position === s.pos);
      renderSeat(s.pos, p);
    });
    const me = info.players.find(p => p.name === myName);
    isReady = me ? !!me.ready : false;
    document.getElementById('readyBtn').textContent = isReady ? '取消准备' : '准备';
  }

  function renderSeat(pos, player) {
    const el = document.getElementById('seat-' + pos);
    if (!el) return;
    const isVip = getVipEnabledFromSession();
    if (!player) {
      el.innerHTML = isVip
        ? `<div class="seat-empty">空位<br><button onclick="addBot('${pos}')">加机器人</button></div>`
        : `<div class="seat-empty">空位<div style="margin-top:8px;font-size:12px;opacity:0.65;">VIP 可加机器人</div></div>`;
      return;
    }
    const tag = player.isBot ? ' 🤖' : '';
    const ready = player.ready ? ' ✓准备' : '';
    el.innerHTML = `<div class="seat-player ${player.isBot ? 'bot' : ''}">
      <div class="seat-name">${escapeHtml(player.name)}${tag}</div>
      <div class="seat-meta">${escapeHtml(seatLabelMap[pos] || pos)}${ready}</div>
      ${player.isBot && isVip ? `<button onclick="removeBot('${pos}')">移除</button>` : ''}
    </div>`;
  }

  function toggleReady() { socket.send(isReady ? 'cancelReady' : 'ready'); }
  function addBot(pos) { socket.send('addBotToSeat', { position: pos }); }
  function removeBot(pos) { socket.send('removeBot', { position: pos }); }
  function leaveRoom() { socket.send('leaveRoom'); redirectLobby(); }

  function goGame() {
    sessionStorage.setItem(`${prefix}_navigating_to_game`, '1');
    try { socket.close(); } catch (_) {}
    authFetch(`${window.GK_API}/roomAccess`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ game, roomId, target: 'game' })
    })
      .then(r => r.json())
      .then(data => {
        if (data.ok && data.token) {
          location.href = `/${game}/game.html?roomId=${roomId}&t=${encodeURIComponent(data.token)}`;
        } else {
          sessionStorage.removeItem(`${prefix}_navigating_to_game`);
        }
      })
      .catch(() => sessionStorage.removeItem(`${prefix}_navigating_to_game`));
  }

  window.redirectLobby = redirectLobby;
  window.toggleReady = toggleReady;
  window.addBot = addBot;
  window.removeBot = removeBot;
  window.leaveRoom = leaveRoom;
}

// ===================== 全站公共「我的战绩 / 积分排行榜」弹窗 =====================
(function initStatsModals() {
  const GAME_LABELS = { huolong: '攉龙', gomoku: '五子棋', xiangqi: '中国象棋', go: '围棋' };

  function ensureStatsModalDom() {
    if (!document.getElementById('siteStatsModalStyle')) {
      const style = document.createElement('style');
      style.id = 'siteStatsModalStyle';
      style.textContent = `
        #siteStatsOverlay, #siteCheckinOverlay, #siteAdminOverlay, #siteThemeOverlay, #siteRulesOverlay {
          display:none; position:fixed; inset:0; background:var(--panel-overlay, rgba(0,0,0,0.72));
          backdrop-filter:blur(4px); -webkit-backdrop-filter:blur(4px);
          align-items:center; justify-content:center; padding:14px;
        }
        #siteStatsOverlay { z-index:10050; }
        #siteCheckinOverlay { z-index:10055; }
        #siteAdminOverlay { z-index:10060; }
        #siteRulesOverlay { z-index:10062; }
        #siteThemeOverlay { z-index:10065; }
        #siteStatsOverlay.show, #siteCheckinOverlay.show, #siteAdminOverlay.show, #siteThemeOverlay.show, #siteRulesOverlay.show { display:flex; }
        .site-stats-box {
          width:560px; max-width:96vw; max-height:84vh; display:flex; flex-direction:column;
          background:var(--panel-bg, #0d1b2a); color:var(--panel-text, #eee);
          border:1px solid var(--panel-border, rgba(200,168,75,0.45)); border-radius:12px;
          box-shadow:0 18px 46px var(--panel-shadow, rgba(0,0,0,0.5));
          overflow:hidden; font-family:'Microsoft YaHei',sans-serif;
        }
        .site-stats-head { display:flex; align-items:center; justify-content:space-between; padding:12px 18px; border-bottom:1px solid var(--panel-divider, rgba(255,255,255,0.1)); }
        .site-stats-title { font-size:15px; font-weight:bold; color:var(--panel-title, #e6c35c); }
        .site-stats-tabs { display:flex; gap:8px; flex-wrap:wrap; }
        .site-stats-tab { padding:6px 14px; border-radius:999px; border:1px solid var(--panel-btn-border, rgba(200,168,75,0.4)); background:transparent; color:var(--panel-dim, #aaa); cursor:pointer; font-size:13px; transition:all .15s; }
        .site-stats-tab:hover { color:var(--panel-title, #e6c35c); }
        .site-stats-tab.active { background:var(--panel-btn-bg, rgba(200,168,75,0.22)); color:var(--panel-title, #e6c35c); font-weight:bold; border-color:var(--panel-border, rgba(200,168,75,0.65)); }
        .site-stats-close { background:none; border:none; color:var(--panel-dim, #aaa); font-size:20px; cursor:pointer; padding:2px 6px; }
        .site-stats-close:hover { color:var(--panel-title, #e6c35c); }
        .site-stats-body { padding:14px 18px; overflow-y:auto; flex:1; font-size:13px; color:var(--panel-text, #eee); }
        .site-stats-empty { text-align:center; color:var(--panel-dim, #8899aa); padding:32px 0; }
        .site-stats-summary { display:flex; gap:14px; flex-wrap:wrap; padding:8px 10px; margin-bottom:10px; background:var(--surface-subtle, var(--panel-field-bg)); border:1px solid var(--panel-divider); border-radius:8px; font-size:12px; color:var(--panel-text); }
        .site-stats-table { width:100%; border-collapse:collapse; }
        .site-stats-table th, .site-stats-table td { padding:8px 6px; border-bottom:1px solid var(--panel-divider, rgba(255,255,255,0.08)); text-align:left; color:var(--panel-text); }
        .site-stats-table th { color:var(--panel-title, #e6c35c); font-weight:600; font-size:12px; }
        .site-stats-row-me { background:var(--panel-btn-bg, rgba(200,168,75,0.14)); }
        .site-stats-dim { color:var(--panel-dim, #8899aa); }
        .site-stats-accent { color:var(--panel-title, #e6c35c); font-weight:bold; }
        .score-pos { color:var(--score-pos, #2e9d5b); font-weight:bold; }
        .score-neg { color:var(--score-neg, #d64545); font-weight:bold; }
        .site-stats-foot { padding:10px 18px; border-top:1px solid var(--panel-divider, rgba(255,255,255,0.08)); display:flex; align-items:center; justify-content:flex-end; gap:10px; }
        .site-stats-foot-hint { margin-right:auto; font-size:11px; color:var(--panel-dim, #8899aa); }
        .site-stats-btn { padding:6px 14px; border-radius:6px; border:1px solid var(--panel-btn-border, rgba(200,168,75,0.45)); background:var(--panel-btn-bg, rgba(200,168,75,0.14)); color:var(--panel-title, #e6c35c); cursor:pointer; font-size:12px; transition:all .15s; font-family:inherit; }
        .site-stats-btn:hover:not(:disabled) { filter:brightness(1.08); }
        .site-stats-btn:disabled { opacity:0.45; cursor:not-allowed; }
        .site-stats-btn.dirty { background:linear-gradient(135deg, #c69a3c, #ecc864); color:#1c1000; font-weight:bold; border-color:rgba(154, 116, 38, 0.55); }
        .admin-table-wrap { width:100%; overflow-x:auto; -webkit-overflow-scrolling:touch; }
        .admin-search-input { flex:1; padding:6px 10px; border-radius:6px; border:1px solid var(--panel-field-border); background:var(--panel-field-bg); color:var(--panel-text); font-size:13px; }
        .admin-input-score { width:78px; padding:4px 6px; border-radius:4px; border:1px solid var(--panel-field-border); background:var(--panel-field-bg); color:var(--panel-text); font-size:12px; }
        .admin-input-score:disabled { opacity:0.5; cursor:not-allowed; }
        .admin-sel-role { padding:4px 6px; border-radius:4px; border:1px solid var(--panel-field-border); background:var(--panel-field-bg); color:var(--panel-text); font-size:12px; }
        .admin-sel-role option { background:var(--panel-bg); color:var(--panel-text); }
        .admin-sel-role:disabled { opacity:0.55; cursor:not-allowed; }
        .admin-vip-lbl { display:inline-flex; align-items:center; gap:5px; cursor:pointer; user-select:none; white-space:nowrap; color:var(--panel-text); }
        .admin-vip-lbl input { accent-color:var(--accent-strong, #c89b2b); width:15px; height:15px; cursor:pointer; }
        .admin-role-super { color:var(--score-neg, #d64545); font-weight:bold; }
        .admin-role-admin { color:var(--accent-strong, #c89b2b); font-weight:bold; }
        .admin-role-self { color:var(--panel-dim); }
        .admin-banned-tag { color:var(--score-neg, #d64545); font-weight:bold; margin-left:4px; }
        .admin-actor-banner { margin-bottom:10px; padding:7px 10px; border-radius:6px; background:var(--surface-subtle, var(--panel-field-bg)); border:1px solid var(--panel-border); font-size:12px; color:var(--panel-title); }
        .admin-feedback-card { padding:10px; margin-bottom:8px; border:1px solid var(--panel-divider); border-radius:8px; background:var(--surface-subtle, var(--panel-field-bg)); }
        .admin-feedback-head { font-size:12px; color:var(--panel-title); margin-bottom:4px; font-weight:600; }
        .admin-feedback-body { white-space:pre-wrap; word-break:break-word; color:var(--panel-text); }
        .admin-feedback-meta { font-size:11px; color:var(--panel-dim); margin-top:4px; }
        .site-rank-badge { display:inline-flex; align-items:center; gap:2px; padding:1px 7px; border-radius:999px; border:1px solid var(--panel-border); background:var(--panel-btn-bg); color:var(--panel-title); font-size:11px; line-height:1.4; vertical-align:middle; white-space:nowrap; font-weight:600; }
        .site-subtabs { display:flex; gap:8px; margin-bottom:12px; flex-wrap:wrap; }
        .site-subtab { padding:5px 12px; border-radius:999px; border:1px solid var(--panel-btn-border); background:var(--surface-subtle, var(--panel-field-bg)); color:var(--panel-dim); cursor:pointer; font-size:12px; transition:all .15s; }
        .site-subtab.active { background:var(--panel-btn-bg); border-color:var(--panel-border); color:var(--panel-title); font-weight:bold; }
        .checkin-entry-btn { position:relative; }
        .checkin-entry-btn.has-red-dot::after { content:''; position:absolute; top:2px; right:2px; width:8px; height:8px; border-radius:50%; background:var(--score-neg, #e53935); box-shadow:0 0 0 2px var(--panel-bg, #0d1b2a); }
        #siteAnnouncementBanner { position:sticky; top:0; left:0; right:0; width:100%; box-sizing:border-box; z-index:9900; display:flex; align-items:center; justify-content:center; gap:10px; padding:8px 36px 8px 14px; background:linear-gradient(90deg, rgba(20, 44, 58, 0.96), rgba(32, 62, 76, 0.96)); border-bottom:1px solid rgba(207, 169, 78, 0.48); color:#ffe28a; font-size:13px; font-weight:600; box-shadow:0 2px 12px var(--panel-shadow, rgba(0,0,0,0.28)); backdrop-filter:blur(8px); }
        #siteAnnouncementBanner .ann-text { max-width:960px; word-break:break-word; line-height:1.45; }
        #siteAnnouncementBanner .ann-close { position:absolute; right:10px; top:50%; transform:translateY(-50%); background:rgba(255,255,255,0.12); border:1px solid rgba(207, 169, 78, 0.4); color:#ffe28a; width:22px; height:22px; border-radius:50%; cursor:pointer; font-size:15px; line-height:20px; padding:0; }
        #siteAnnouncementBanner .ann-close:hover { filter:brightness(1.1); }
        .checkin-box { width:520px; max-width:96vw; background:var(--panel-bg); color:var(--panel-text); border:1px solid var(--panel-border); border-radius:14px; overflow:hidden; font-family:'Microsoft YaHei',sans-serif; box-shadow:0 16px 40px var(--panel-shadow, rgba(0,0,0,0.5)); }
        .checkin-summary { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; padding:10px 14px; margin-bottom:14px; border-radius:8px; background:var(--surface-subtle, var(--panel-field-bg)); border:1px solid var(--panel-divider); font-size:13px; }
        .checkin-grid { display:grid; grid-template-columns:repeat(4, minmax(0,1fr)); gap:8px; margin-bottom:16px; }
        .checkin-day { position:relative; padding:10px 6px; border-radius:10px; border:1px solid var(--panel-divider); background:var(--surface-subtle, var(--panel-field-bg)); text-align:center; transition:all .15s; }
        .checkin-day.day-7 { grid-column:span 2; background:var(--panel-btn-bg); border-color:var(--panel-border); }
        .checkin-day.done { border-color:var(--score-pos, #2e9d5b); background:var(--surface-subtle, var(--panel-field-bg)); }
        .checkin-day.today { border-color:var(--accent-strong, #c89b2b); background:var(--panel-btn-bg); box-shadow:0 0 0 1px var(--accent-strong, #c89b2b); }
        .checkin-day-title { font-size:11px; color:var(--panel-dim); margin-bottom:4px; }
        .checkin-day-reward { font-size:16px; font-weight:bold; color:var(--panel-title); }
        .checkin-day-status { font-size:11px; margin-top:4px; color:var(--panel-dim); }
        .checkin-day.done .checkin-day-status { color:var(--score-pos, #2e9d5b); font-weight:600; }
        .checkin-day.today .checkin-day-status { color:var(--accent-strong, #c89b2b); font-weight:bold; }
        .checkin-action-btn { width:100%; padding:11px 16px; border-radius:8px; border:1px solid rgba(154, 116, 38, 0.55); background:linear-gradient(135deg, #c69a3c, #ecc864); color:#1c1000; font-size:15px; font-weight:bold; cursor:pointer; transition:all .15s; }
        .checkin-action-btn:hover:not(:disabled) { filter:brightness(1.06); }
        .checkin-action-btn:disabled { opacity:0.55; cursor:not-allowed; background:var(--panel-field-bg); color:var(--panel-dim); border:1px solid var(--panel-divider); }
        .admin-stats-grid { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:10px; margin-bottom:14px; }
        .admin-stat-card { padding:12px; border-radius:10px; background:var(--surface-subtle, var(--panel-field-bg)); border:1px solid var(--panel-divider); }
        .admin-stat-label { font-size:12px; color:var(--panel-dim); margin-bottom:6px; }
        .admin-stat-val { font-size:20px; font-weight:bold; color:var(--panel-title); }
        .admin-stat-val.is-pos { color:var(--score-pos, #2e9d5b); }
        .admin-stat-val.is-neg { color:var(--score-neg, #d64545); }
        .admin-stat-val.is-accent { color:var(--accent-strong, #c89b2b); }
        .admin-stat-sub { font-size:11px; color:var(--panel-dim); margin-top:4px; }
        .admin-games-grid { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:10px; }
        .admin-game-card { padding:10px 12px; border-radius:8px; background:var(--surface-subtle, var(--panel-field-bg)); border:1px solid var(--panel-divider); display:flex; align-items:center; justify-content:space-between; color:var(--panel-text); }
        .admin-ann-box { display:flex; flex-direction:column; gap:12px; }
        .admin-ann-textarea { width:100%; min-height:110px; box-sizing:border-box; padding:10px 12px; border-radius:8px; border:1px solid var(--panel-field-border); background:var(--panel-field-bg); color:var(--panel-text); font-size:13px; line-height:1.5; resize:vertical; font-family:inherit; }
        .site-theme-grid { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:10px; }
        .site-theme-card { display:flex; flex-direction:column; align-items:flex-start; gap:6px; padding:12px 14px; border-radius:10px; border:1.5px solid var(--panel-divider); background:var(--surface-subtle, var(--panel-field-bg)); color:var(--panel-text); cursor:pointer; text-align:left; font-family:inherit; transition:all .15s; }
        .site-theme-card:hover { border-color:var(--panel-border); }
        .site-theme-card.active { border-color:var(--accent-strong, #c89b2b); background:var(--panel-btn-bg); box-shadow:0 0 0 1px var(--accent-strong, #c89b2b); }
        .site-theme-swatch { width:100%; height:24px; border-radius:6px; border:1px solid var(--panel-divider); }
        .site-theme-name { font-size:14px; font-weight:700; color:var(--panel-title); }
        .site-theme-desc { font-size:11px; color:var(--panel-dim); }
        @media (max-width: 600px) {
          .site-stats-box { max-height:90dvh; }
          .site-stats-head { padding:10px 12px; }
          .site-stats-body { padding:10px 12px; font-size:12px; }
          .site-stats-foot { padding:8px 12px; gap:6px; flex-wrap:wrap; }
          .checkin-box { max-height:90dvh; display:flex; flex-direction:column; }
          .site-theme-grid { gap:8px; }
          .site-theme-card { padding:10px; }
          .checkin-grid { grid-template-columns:repeat(2, minmax(0,1fr)); }
          .checkin-day.day-7 { grid-column:span 2; }
          .admin-stats-grid { grid-template-columns:repeat(2, minmax(0,1fr)); }
          .admin-games-grid { grid-template-columns:1fr; }
          .site-stats-tabs { flex-wrap:wrap; gap:6px; }
          .site-stats-tab { padding:5px 10px; font-size:12px; }
        }
      `;
      document.head.appendChild(style);
    }
    let overlay = document.getElementById('siteStatsOverlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'siteStatsOverlay';
      overlay.innerHTML = `
        <div class="site-stats-box" onclick="event.stopPropagation()">
          <div class="site-stats-head">
            <div class="site-stats-tabs">
              <button type="button" id="siteStatsTabRecords" class="site-stats-tab">我的战绩</button>
              <button type="button" id="siteStatsTabBoard" class="site-stats-tab">积分排行榜</button>
            </div>
            <button type="button" class="site-stats-close" id="siteStatsCloseBtn">×</button>
          </div>
          <div class="site-stats-body" id="siteStatsBody"></div>
          <div class="site-stats-foot">
            <button type="button" class="site-stats-btn" id="siteStatsRefreshBtn">刷新</button>
            <button type="button" class="site-stats-btn" id="siteStatsCloseFootBtn">关闭</button>
          </div>
        </div>`;
      overlay.addEventListener('click', () => overlay.classList.remove('show'));
      document.body.appendChild(overlay);
      document.getElementById('siteStatsCloseBtn').onclick = () => overlay.classList.remove('show');
      document.getElementById('siteStatsCloseFootBtn').onclick = () => overlay.classList.remove('show');
      document.getElementById('siteStatsTabRecords').onclick = () => openStatsModal('records');
      document.getElementById('siteStatsTabBoard').onclick = () => openStatsModal('leaderboard');
      document.getElementById('siteStatsRefreshBtn').onclick = () => {
        const curTab = overlay.dataset.tab || 'records';
        if (curTab === 'leaderboard') {
          openStatsModal('leaderboard', overlay.dataset.lbRange || 'all');
        } else if (curTab === 'records') {
          renderRecords(document.getElementById('siteStatsBody'), overlay.dataset.recGame || 'all');
        } else {
          openStatsModal(curTab);
        }
      };
    }
    return overlay;
  }

  function formatTime(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function huolongTeamOfPosition(position) {
    const seat = ['bottom', 'right', 'top', 'left'].indexOf(String(position || '').toLowerCase());
    return seat >= 0 ? (seat % 2) : -1;
  }

  function isRecordWinForUser(r, username, delta) {
    if (!r || !username) return false;
    if (r.winner === username) return true;
    if (r.winner === 'banker' || r.winner === 'idle') {
      const players = Array.isArray(r.players) ? r.players : [];
      const mine = players.find(p => p && typeof p === 'object' && p.name === username);
      if (mine) {
        const myTeam = typeof mine.team === 'number' ? mine.team : huolongTeamOfPosition(mine.position);
        const banker = players.find(p => p && typeof p === 'object' && p.isBanker === true);
        const bankerTeam = banker
          ? (typeof banker.team === 'number' ? banker.team : huolongTeamOfPosition(banker.position))
          : -1;
        if (myTeam >= 0 && bankerTeam >= 0) {
          return r.winner === 'banker' ? myTeam === bankerTeam : myTeam !== bankerTeam;
        }
      }
      return delta > 0;
    }
    return false;
  }

  async function renderRecords(body, gameFilter = 'all') {
    const gMode = ['huolong', 'gomoku', 'xiangqi', 'go'].includes(gameFilter) ? gameFilter : 'all';
    const overlay = document.getElementById('siteStatsOverlay');
    if (overlay) overlay.dataset.recGame = gMode;

    const filterTabsHtml = `<div class="site-subtabs">
      <button type="button" class="site-subtab${gMode === 'all' ? ' active' : ''}" data-rec-game="all">全部</button>
      <button type="button" class="site-subtab${gMode === 'huolong' ? ' active' : ''}" data-rec-game="huolong">🎴 攉龙</button>
      <button type="button" class="site-subtab${gMode === 'gomoku' ? ' active' : ''}" data-rec-game="gomoku">⚫ 五子棋</button>
      <button type="button" class="site-subtab${gMode === 'xiangqi' ? ' active' : ''}" data-rec-game="xiangqi">♟️ 中国象棋</button>
      <button type="button" class="site-subtab${gMode === 'go' ? ' active' : ''}" data-rec-game="go">⚪ 围棋</button>
    </div>`;

    const bindFilterEvents = () => {
      body.querySelectorAll('[data-rec-game]').forEach(btn => {
        btn.onclick = () => renderRecords(body, btn.dataset.recGame);
      });
    };

    body.innerHTML = `${filterTabsHtml}<div class="site-stats-empty">正在加载战绩...</div>`;
    bindFilterEvents();
    try {
      const apiUrl = gMode !== 'all'
        ? `/api/records?limit=30&game=${encodeURIComponent(gMode)}`
        : '/api/records?limit=30';
      const res = await authFetch(apiUrl);
      const data = await res.json();
      if (!data.ok) {
        body.innerHTML = `${filterTabsHtml}<div class="site-stats-empty">${escapeHtml(data.message || '加载失败')}</div>`;
        bindFilterEvents();
        return;
      }
      const list = Array.isArray(data.records) ? data.records : [];
      if (!list.length) {
        const emptyLabel = gMode === 'all' ? '暂无完局战绩，快去开一局吧！' : `暂无${escapeHtml(GAME_LABELS[gMode] || gMode)}完局战绩`;
        body.innerHTML = `${filterTabsHtml}<div class="site-stats-empty">${emptyLabel}</div>`;
        bindFilterEvents();
        return;
      }
      const me = getSiteUser()?.username || '';
      let wins = 0;
      let netScore = 0;
      const rows = list.map(r => {
        const gameName = GAME_LABELS[r.game] || r.game || '-';
        const delta = me && r.scoreChanges && typeof r.scoreChanges[me] === 'number' ? r.scoreChanges[me] : 0;
        netScore += delta;
        if (isRecordWinForUser(r, me, delta)) wins++;
        const deltaHtml = delta > 0
          ? `<span class="score-pos">+${delta}</span>`
          : delta < 0
            ? `<span class="score-neg">${delta}</span>`
            : '<span>0</span>';
        const winnerText = r.winner === 'banker' ? '庄家胜'
          : r.winner === 'idle' ? '闲家胜'
            : r.winner === 'draw' ? '和棋'
              : (r.winner || '-');
        const names = (Array.isArray(r.players) ? r.players : [])
          .map(p => typeof p === 'string' ? p : (p && p.name ? (p.isBot ? `🤖${p.name}` : p.name) : ''))
          .filter(Boolean)
          .join('、');
        const replayBtn = r.hasReplay && r.id
          ? `<a class="site-stats-btn" style="text-decoration:none;padding:3px 9px;white-space:nowrap;" href="/replay.html?id=${encodeURIComponent(r.id)}">📼 复盘</a>`
          : '<span class="site-stats-dim" style="font-size:11px;">-</span>';
        return `<tr>
          <td>${escapeHtml(gameName)}</td>
          <td>#${escapeHtml(r.roomId ?? '-')}</td>
          <td>${escapeHtml(winnerText)}</td>
          <td>${deltaHtml}</td>
          <td title="${escapeHtml(names)}" style="max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(names || '-')}</td>
          <td class="site-stats-dim" style="white-space:nowrap;">${escapeHtml(formatTime(r.endedAt))}</td>
          <td style="text-align:right;white-space:nowrap;">${replayBtn}</td>
        </tr>`;
      }).join('');
      const winRate = Math.round((wins / list.length) * 100);
      const netHtml = netScore > 0 ? `<span class="score-pos">+${netScore}</span>` : netScore < 0 ? `<span class="score-neg">${netScore}</span>` : '0';
      body.innerHTML = `${filterTabsHtml}<div class="site-stats-summary">
        <span>近期对局：<b>${list.length}</b></span>
        <span>胜场：<b>${wins}</b></span>
        <span>胜率：<b>${winRate}%</b></span>
        <span>净积分：${netHtml}</span>
      </div><div class="admin-table-wrap"><table class="site-stats-table">
        <thead><tr><th>游戏</th><th>房号</th><th>胜方</th><th>积分</th><th>参战玩家</th><th>时间</th><th style="text-align:right;">复盘</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`;
      bindFilterEvents();
    } catch (_) {
      body.innerHTML = `${filterTabsHtml}<div class="site-stats-empty">网络错误，请稍后重试</div>`;
      bindFilterEvents();
    }
  }

  async function renderLeaderboard(body, range = 'all') {
    const rMode = range === 'week' ? 'week' : 'all';
    const overlay = document.getElementById('siteStatsOverlay');
    if (overlay) overlay.dataset.lbRange = rMode;

    const subTabsHtml = `<div class="site-subtabs">
      <button type="button" class="site-subtab${rMode === 'all' ? ' active' : ''}" data-lb-range="all">🏆 总积分榜</button>
      <button type="button" class="site-subtab${rMode === 'week' ? ' active' : ''}" data-lb-range="week">🔥 本周活跃榜</button>
    </div>`;

    body.innerHTML = `${subTabsHtml}<div class="site-stats-empty">正在加载${rMode === 'week' ? '本周活跃榜' : '总积分榜'}...</div>`;
    body.querySelectorAll('[data-lb-range]').forEach(btn => {
      btn.onclick = () => renderLeaderboard(body, btn.dataset.lbRange);
    });

    try {
      const res = await authFetch(`/api/leaderboard?limit=50&range=${encodeURIComponent(rMode)}`);
      const data = await res.json();
      if (!data.ok) {
        body.innerHTML = `${subTabsHtml}<div class="site-stats-empty">${escapeHtml(data.message || '加载失败')}</div>`;
        body.querySelectorAll('[data-lb-range]').forEach(btn => {
          btn.onclick = () => renderLeaderboard(body, btn.dataset.lbRange);
        });
        return;
      }
      const list = Array.isArray(data.leaderboard) ? data.leaderboard : [];
      if (!list.length) {
        const emptyMsg = rMode === 'week' ? '本周暂无完局记录，快去开一局上榜吧！' : '暂无排行数据';
        body.innerHTML = `${subTabsHtml}<div class="site-stats-empty">${emptyMsg}</div>`;
        body.querySelectorAll('[data-lb-range]').forEach(btn => {
          btn.onclick = () => renderLeaderboard(body, btn.dataset.lbRange);
        });
        return;
      }
      const me = getSiteUser()?.username || '';
      const medals = ['🥇', '🥈', '🥉'];
      let tableHtml = '';
      if (rMode === 'week') {
        const rows = list.map((u, idx) => {
          const rank = idx < 3 ? medals[idx] : `#${idx + 1}`;
          const isMe = u.username === me;
          const vipTag = u.vip ? ' 👑VIP' : '';
          const meTag = isMe ? '（我）' : '';
          const badge = renderRankBadge(u.rank || u.totalScore || u.score || 0);
          const games = Number(u.games ?? u.matches ?? u.matchCount ?? u.weekGames ?? u.rounds ?? 0) || 0;
          const delta = Number(u.weekScore ?? u.scoreDelta ?? u.netScore ?? u.delta ?? u.score ?? 0) || 0;
          const deltaHtml = delta > 0
            ? `<span class="score-pos">+${delta}</span>`
            : delta < 0
              ? `<span class="score-neg">${delta}</span>`
              : '<span>0</span>';
          return `<tr class="${isMe ? 'site-stats-row-me' : ''}">
            <td style="width:52px;">${rank}</td>
            <td>${renderAvatarHtml(u.avatar, { username: u.username, vip: u.vip, size: 22 })} ${escapeHtml(u.username)}${vipTag} ${badge}${meTag}</td>
            <td class="site-stats-dim" style="text-align:right;white-space:nowrap;">${games} 局</td>
            <td style="text-align:right;white-space:nowrap;">${deltaHtml}</td>
          </tr>`;
        }).join('');
        tableHtml = `<div class="admin-table-wrap"><table class="site-stats-table">
          <thead><tr><th>排名</th><th>玩家</th><th style="text-align:right;">近7日完局</th><th style="text-align:right;">近7日净增</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>`;
      } else {
        const rows = list.map((u, idx) => {
          const rank = idx < 3 ? medals[idx] : `#${idx + 1}`;
          const isMe = u.username === me;
          const vipTag = u.vip ? ' 👑VIP' : '';
          const meTag = isMe ? '（我）' : '';
          const badge = renderRankBadge(u.rank || u.score || 0);
          return `<tr class="${isMe ? 'site-stats-row-me' : ''}">
            <td style="width:52px;">${rank}</td>
            <td>${renderAvatarHtml(u.avatar, { username: u.username, vip: u.vip, size: 22 })} ${escapeHtml(u.username)}${vipTag} ${badge}${meTag}</td>
            <td class="site-stats-accent" style="text-align:right;">${Number(u.score) || 0}</td>
          </tr>`;
        }).join('');
        tableHtml = `<div class="admin-table-wrap"><table class="site-stats-table">
          <thead><tr><th>排名</th><th>玩家</th><th style="text-align:right;">总积分</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>`;
      }
      body.innerHTML = `${subTabsHtml}${tableHtml}`;
      body.querySelectorAll('[data-lb-range]').forEach(btn => {
        btn.onclick = () => renderLeaderboard(body, btn.dataset.lbRange);
      });
    } catch (_) {
      body.innerHTML = `${subTabsHtml}<div class="site-stats-empty">网络错误，请稍后重试</div>`;
      body.querySelectorAll('[data-lb-range]').forEach(btn => {
        btn.onclick = () => renderLeaderboard(body, btn.dataset.lbRange);
      });
    }
  }

  function openStatsModal(tab = 'records', lbRange = 'all') {
    const overlay = ensureStatsModalDom();
    overlay.dataset.tab = tab;
    overlay.classList.add('show');
    document.getElementById('siteStatsTabRecords').classList.toggle('active', tab === 'records');
    document.getElementById('siteStatsTabBoard').classList.toggle('active', tab === 'leaderboard');
    const body = document.getElementById('siteStatsBody');
    if (tab === 'leaderboard') renderLeaderboard(body, lbRange || overlay.dataset.lbRange || 'all');
    else renderRecords(body);
  }

  window.openRecordsModal = () => openStatsModal('records');
  window.openLeaderboardModal = (range = 'all') => openStatsModal('leaderboard', range);

  // ===================== 全站实时公告横幅 =====================
  const ANN_DISMISS_KEY = 'site_ann_dismissed';

  function isAnnouncementPage() {
    try {
      const p = (location.pathname || '').toLowerCase().replace(/\\/g, '/');
      if (p === '/' || p === '' || p.endsWith('/login.html')) return true;
      return /\/(huolong|go|xiangqi|gomoku)\/(index\.html)?$/.test(p);
    } catch (_) {
      return false;
    }
  }

  async function initSiteAnnouncement(forceShow = false) {
    ensureStatsModalDom();
    try {
      const res = await fetch('/api/announcement', { credentials: 'include' });
      const data = await res.json().catch(() => ({}));
      const ann = (data && data.announcement) ? data.announcement : data;
      const enabled = !!(ann && ann.enabled);
      const text = ann && ann.text ? String(ann.text).trim() : '';
      const existing = document.getElementById('siteAnnouncementBanner');

      if (!enabled || !text) {
        if (existing) existing.remove();
        return;
      }

      const sig = `${ann.updatedAt || ''}|${text}`;
      if (!forceShow) {
        try {
          if (sessionStorage.getItem(ANN_DISMISS_KEY) === sig) {
            if (existing) existing.remove();
            return;
          }
        } catch (_) {}
      }

      let banner = existing;
      if (!banner) {
        banner = document.createElement('div');
        banner.id = 'siteAnnouncementBanner';
        banner.setAttribute('role', 'status');
        document.body.prepend(banner);
      }
      banner.innerHTML = `<span>📢</span><span class="ann-text">${escapeHtml(text)}</span><button type="button" class="ann-close" aria-label="关闭公告" title="关闭">×</button>`;
      const closeBtn = banner.querySelector('.ann-close');
      if (closeBtn) {
        closeBtn.onclick = () => {
          try { sessionStorage.setItem(ANN_DISMISS_KEY, sig); } catch (_) {}
          banner.remove();
        };
      }
    } catch (_) {}
  }

  window.initSiteAnnouncement = initSiteAnnouncement;

  // ===================== 每日 7 日签到系统 =====================
  const DEFAULT_CHECKIN_REWARDS = [5, 8, 10, 12, 15, 20, 30];

  function updateCheckinRedDot(needCheckin) {
    document.querySelectorAll('#dailyCheckinBtn, .checkin-entry-btn').forEach(btn => {
      btn.classList.toggle('has-red-dot', !!needCheckin);
    });
  }

  async function refreshCheckinBadge() {
    if (!getSiteToken()) {
      updateCheckinRedDot(false);
      return null;
    }
    try {
      const res = await authFetch('/api/checkin/status');
      const data = await res.json().catch(() => ({}));
      if (!data || !data.ok) return null;
      const checkedIn = !!(data.checkedInToday ?? data.checkedIn ?? (data.canCheckin === false));
      updateCheckinRedDot(!checkedIn);
      return data;
    } catch (_) {
      return null;
    }
  }

  function syncScoreUiAcrossPage(newScore, newRank) {
    try {
      const u = getSiteUser();
      if (u) {
        if (typeof newScore === 'number' && Number.isFinite(newScore)) u.score = newScore;
        if (newRank) u.rank = newRank;
        setSiteUser(u);
        const pickerWelcome = document.getElementById('pickerWelcome');
        if (pickerWelcome) {
          const vipTag = u.vip ? ' · 👑VIP' : '';
          pickerWelcome.innerHTML = `欢迎，${escapeHtml(u.username)}${vipTag} ${renderRankBadge(u.rank || u.score || 0)} · 积分 ${Number(u.score) || 0}`;
        }
      }
      const curScoreEl = document.getElementById('currentScore');
      if (curScoreEl && typeof newScore === 'number' && Number.isFinite(newScore)) {
        curScoreEl.textContent = `积分：${newScore}`;
      }
    } catch (_) {}
  }

  function ensureCheckinModalDom() {
    ensureStatsModalDom();
    let overlay = document.getElementById('siteCheckinOverlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'siteCheckinOverlay';
      overlay.innerHTML = `
        <div class="checkin-box" onclick="event.stopPropagation()">
          <div class="site-stats-head">
            <div class="site-stats-title">📅 每日签到 · 7日连签奖励</div>
            <button type="button" class="site-stats-close" id="siteCheckinCloseBtn">×</button>
          </div>
          <div class="site-stats-body" id="siteCheckinBody"></div>
        </div>`;
      overlay.addEventListener('click', () => overlay.classList.remove('show'));
      document.body.appendChild(overlay);
      document.getElementById('siteCheckinCloseBtn').onclick = () => overlay.classList.remove('show');
    }
    return overlay;
  }

  function renderCheckinBody(body, status) {
    const u = getSiteUser() || {};
    const rewards = Array.isArray(status.rewards) && status.rewards.length === 7
      ? status.rewards
      : DEFAULT_CHECKIN_REWARDS;
    const checkedIn = !!(status.checkedInToday ?? status.checkedIn ?? (status.canCheckin === false));
    const streak = Math.max(0, Number(status.streak ?? status.consecutiveDays ?? 0) || 0);
    const totalScore = Number(status.score ?? u.score ?? 0) || 0;
    const rankObj = status.rank || getScoreRank(totalScore);

    // 计算 7 天周期内已签与今日档位（1~7）
    const doneCount = checkedIn ? (((streak - 1) % 7) + 1) : (streak % 7);
    const todayDay = checkedIn ? doneCount : (doneCount + 1);
    const todayReward = Number(status.todayReward ?? status.nextReward ?? rewards[Math.min(6, Math.max(0, todayDay - 1))]) || rewards[0];

    const cellsHtml = rewards.map((pts, i) => {
      const dayNum = i + 1;
      const isDone = dayNum <= doneCount;
      const isToday = !checkedIn && dayNum === todayDay;
      const cls = ['checkin-day'];
      if (dayNum === 7) cls.push('day-7');
      if (isDone) cls.push('done');
      if (isToday) cls.push('today');
      const statusText = isDone ? '✓ 已领取' : (isToday ? '今日可领' : `第${dayNum}天`);
      return `<div class="${cls.join(' ')}">
        <div class="checkin-day-title">第 ${dayNum} 天${dayNum === 7 ? ' · 大奖' : ''}</div>
        <div class="checkin-day-reward">+${Number(pts) || 0}</div>
        <div class="checkin-day-status">${statusText}</div>
      </div>`;
    }).join('');

    body.innerHTML = `
      <div class="checkin-summary">
        <span>连续签到：<b class="site-stats-accent">${streak}</b> 天</span>
        <span>当前积分：<b class="site-stats-accent">${totalScore}</b> ${renderRankBadge(rankObj)}</span>
      </div>
      <div class="checkin-grid">${cellsHtml}</div>
      <button type="button" class="checkin-action-btn" id="doCheckinSubmitBtn"${checkedIn ? ' disabled' : ''}>
        ${checkedIn ? '今日已签到 ✓ 明天再来' : `立即签到（领 +${todayReward} 积分）`}
      </button>`;

    const submitBtn = document.getElementById('doCheckinSubmitBtn');
    if (submitBtn && !checkedIn) {
      submitBtn.onclick = async () => {
        submitBtn.disabled = true;
        submitBtn.textContent = '签到中...';
        try {
          const r = await authFetch('/api/checkin', { method: 'POST' });
          const d = await r.json().catch(() => ({}));
          if (!d.ok) {
            showNotification(d.message || '签到失败', 'error');
            submitBtn.disabled = false;
            submitBtn.textContent = `立即签到（领 +${todayReward} 积分）`;
            return;
          }
          const gained = Number(d.reward ?? d.points ?? todayReward) || todayReward;
          const updatedScore = Number(d.score ?? (totalScore + gained));
          const updatedRank = d.rank || getScoreRank(updatedScore);
          const updatedStreak = Number(d.streak ?? d.consecutiveDays ?? (streak + 1)) || (streak + 1);

          if (typeof SoundFX !== 'undefined' && SoundFX && typeof SoundFX.playWin === 'function') {
            SoundFX.playWin();
          }
          updateCheckinRedDot(false);
          syncScoreUiAcrossPage(updatedScore, updatedRank);
          showNotification(`签到成功！获得 +${gained} 积分`, 'success', 2800);
          renderCheckinBody(body, {
            ...status,
            checkedInToday: true,
            streak: updatedStreak,
            score: updatedScore,
            rank: updatedRank,
            rewards
          });
        } catch (_) {
          showNotification('网络错误，请稍后重试', 'error');
          submitBtn.disabled = false;
          submitBtn.textContent = `立即签到（领 +${todayReward} 积分）`;
        }
      };
    }
  }

  async function openCheckinModal() {
    if (!getSiteToken()) {
      showNotification('请先登录后再签到', 'info');
      return;
    }
    const overlay = ensureCheckinModalDom();
    const body = document.getElementById('siteCheckinBody');
    overlay.classList.add('show');
    body.innerHTML = '<div class="site-stats-empty">正在加载签到状态...</div>';
    try {
      const res = await authFetch('/api/checkin/status');
      const data = await res.json().catch(() => ({}));
      if (!data.ok) {
        body.innerHTML = `<div class="site-stats-empty">${escapeHtml(data.message || '加载失败')}</div>`;
        return;
      }
      const checkedIn = !!(data.checkedInToday ?? data.checkedIn ?? (data.canCheckin === false));
      updateCheckinRedDot(!checkedIn);
      renderCheckinBody(body, data);
    } catch (_) {
      body.innerHTML = '<div class="site-stats-empty">网络错误，请稍后重试</div>';
    }
  }

  window.openCheckinModal = openCheckinModal;
  window.refreshCheckinBadge = refreshCheckinBadge;

  // ---- 管理员后台弹窗（4 Tab：用户管理 / 运营概览 / 全站公告 / 玩家反馈） ----
  function ensureAdminModalDom() {
    ensureStatsModalDom();
    let overlay = document.getElementById('siteAdminOverlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'siteAdminOverlay';
      overlay.innerHTML = `
        <div class="site-stats-box" style="width:820px;max-width:96vw;" onclick="event.stopPropagation()">
          <div class="site-stats-head">
            <div class="site-stats-tabs">
              <button type="button" id="adminTabUsers" class="site-stats-tab active">用户管理</button>
              <button type="button" id="adminTabStats" class="site-stats-tab">📊 运营概览</button>
              <button type="button" id="adminTabAnnouncement" class="site-stats-tab">📢 全站公告</button>
              <button type="button" id="adminTabFeedbacks" class="site-stats-tab">玩家反馈</button>
              <button type="button" id="adminTabSecurity" class="site-stats-tab">🛡️ 安全审计</button>
            </div>
            <button type="button" class="site-stats-close" id="adminCloseBtn">×</button>
          </div>
          <div class="site-stats-body" id="adminModalBody"></div>
          <div class="site-stats-foot">
            <span id="adminFootHint" class="site-stats-foot-hint">提示：修改积分、VIP、角色或封禁状态后，点击右侧「保存」生效</span>
            <button type="button" class="site-stats-btn" id="adminRefreshBtn">刷新</button>
            <button type="button" class="site-stats-btn" id="adminCloseFootBtn">关闭</button>
          </div>
        </div>`;
      overlay.addEventListener('click', () => { overlay.classList.remove('show'); });
      document.body.appendChild(overlay);
      document.getElementById('adminCloseBtn').onclick = () => { overlay.classList.remove('show'); };
      document.getElementById('adminCloseFootBtn').onclick = () => { overlay.classList.remove('show'); };
      document.getElementById('adminTabUsers').onclick = () => openAdminModal('users');
      document.getElementById('adminTabStats').onclick = () => openAdminModal('stats');
      document.getElementById('adminTabAnnouncement').onclick = () => openAdminModal('announcement');
      document.getElementById('adminTabFeedbacks').onclick = () => openAdminModal('feedbacks');
      document.getElementById('adminTabSecurity').onclick = () => openAdminModal('security');
      document.getElementById('adminRefreshBtn').onclick = () => {
        const curTab = overlay.dataset.tab || 'users';
        if (curTab === 'users') window.adminSearchUsers();
        else openAdminModal(curTab);
      };
    }
    return overlay;
  }

  async function renderAdminUsers(body, keyword = '') {
    body.innerHTML = '<div class="site-stats-empty">正在加载用户列表...</div>';
    try {
      const res = await authFetch(`/api/admin/users?q=${encodeURIComponent(keyword)}`);
      const data = await res.json();
      if (!data.ok) {
        body.innerHTML = `<div class="site-stats-empty">${escapeHtml(data.message || '无权限')}</div>`;
        return;
      }
      const meUser = getSiteUser() || {};
      const me = meUser.username || '';
      const roleRank = (r) => (r === 'superadmin' ? 2 : r === 'admin' ? 1 : 0);
      const myRole = data.actorRole === 'superadmin' || data.actorRole === 'admin'
        ? data.actorRole
        : (meUser.role === 'superadmin' || meUser.isSuperAdmin ? 'superadmin' : (meUser.role === 'admin' || meUser.isAdmin ? 'admin' : 'user'));
      if (meUser.username && meUser.role !== myRole) {
        meUser.role = myRole;
        meUser.isAdmin = myRole === 'superadmin' || myRole === 'admin';
        meUser.isSuperAdmin = myRole === 'superadmin';
        setSiteUser(meUser);
      }
      const isSuper = myRole === 'superadmin';
      ['adminTabStats', 'adminTabAnnouncement', 'adminTabFeedbacks', 'adminTabSecurity'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = isSuper ? '' : 'none';
      });
      const myRank = roleRank(myRole);
      const list = Array.isArray(data.users) ? data.users : [];
      const rows = list.map((u, idx) => {
        const isSelf = u.username === me;
        const tRole = u.role === 'superadmin' ? 'superadmin' : (u.role === 'admin' ? 'admin' : 'user');
        const tRank = roleRank(tRole);
        const isBanned = !!u.banned;
        const canEditRow = isSuper || tRank <= myRank;
        const canEditRole = !isSelf && isSuper;
        // 封禁权限：自身禁用；仅超级管理员可封禁或解封普通用户与管理员
        const canEditBan = !isSelf && isSuper && tRole !== 'superadmin';
        let roleOptions = '';
        if (isSuper && !isSelf) {
          roleOptions = `<option value="user"${tRole === 'user' ? ' selected' : ''}>普通</option>
              <option value="admin"${tRole === 'admin' ? ' selected' : ''}>管理员</option>
              <option value="superadmin"${tRole === 'superadmin' ? ' selected' : ''}>超级管理员</option>`;
        } else if (tRole === 'superadmin') {
          roleOptions = '<option value="superadmin" selected>超级管理员</option>';
        } else {
          roleOptions = `<option value="user"${tRole === 'user' ? ' selected' : ''}>普通</option>
              <option value="admin"${tRole === 'admin' ? ' selected' : ''}>管理员</option>`;
        }
        const roleTitle = isSelf
          ? '不能修改当前登录账号的角色'
          : (canEditRole ? '调整该账号角色' : '仅超级管理员可调整角色');
        const banTitle = isSelf
          ? '不能封禁当前登录账号'
          : (canEditBan ? '封禁后该账号无法登录或连接对局' : '仅超级管理员可封禁或解封账号');
        const canEditScore = isSuper;
        return `<tr data-idx="${idx}" data-username="${escapeHtml(u.username)}" data-orig-score="${Number(u.score) || 0}" data-orig-vip="${u.vip ? '1' : '0'}" data-orig-role="${tRole}" data-orig-banned="${isBanned ? '1' : '0'}">
          <td style="white-space:nowrap;">${escapeHtml(u.username)}${tRole === 'superadmin' ? ' <small class="admin-role-super">[超级管理员]</small>' : tRole === 'admin' ? ' <small class="admin-role-admin">[管理员]</small>' : ''}${isSelf ? ' <small class="admin-role-self">(我)</small>' : ''}<small class="admin-banned-tag" style="${isBanned ? '' : 'display:none;'}">[已封禁]</small></td>
          <td><input type="number" class="admin-input-score" value="${Number(u.score) || 0}" step="1"${canEditScore ? '' : ' disabled title="仅超级管理员可修改积分"'}></td>
          <td><label class="admin-vip-lbl"><input type="checkbox" class="admin-chk-vip"${u.vip ? ' checked' : ''}${canEditRow ? '' : ' disabled'}><span>${u.vip ? '已开' : '关闭'}</span></label></td>
          <td>
            <select class="admin-sel-role"${canEditRole ? '' : ' disabled'} title="${roleTitle}">
              ${roleOptions}
            </select>
          </td>
          <td><label class="admin-vip-lbl" title="${banTitle}"><input type="checkbox" class="admin-chk-banned"${isBanned ? ' checked' : ''}${canEditBan ? '' : ' disabled'}><span class="admin-ban-txt">${isBanned ? '封禁' : '正常'}</span></label></td>
          <td><button type="button" class="site-stats-btn admin-save-btn" disabled>保存</button></td>
        </tr>`;
      }).join('');
      const actorBanner = isSuper
        ? '<div class="admin-actor-banner">当前身份：<b>超级管理员</b>（拥有全部权限：可修改积分、VIP、角色与封禁状态，并可管理运营概览、公告、反馈、安全审计与 AI 引擎）</div>'
        : '<div class="admin-actor-banner">当前身份：<b>管理员</b>（仅保留开通/管理 VIP 权限，其余管理权限仅超级管理员可用）</div>';
      body.innerHTML = `${actorBanner}<div style="display:flex;gap:8px;margin-bottom:10px;">
        <input id="adminSearchInput" class="admin-search-input" value="${escapeHtml(keyword)}" placeholder="搜索用户名或邮箱...">
        <button type="button" class="site-stats-btn" id="adminSearchBtn">搜索</button>
      </div>
      <div class="admin-table-wrap">
        <table class="site-stats-table">
          <thead><tr><th>用户</th><th>积分</th><th>VIP</th><th>角色</th><th>封禁</th><th>确认</th></tr></thead>
          <tbody id="adminUsersTbody">${rows || '<tr><td colspan="6" class="site-stats-empty">无匹配用户</td></tr>'}</tbody>
        </table>
      </div>`;

      const searchInput = document.getElementById('adminSearchInput');
      const searchBtn = document.getElementById('adminSearchBtn');
      if (searchBtn) searchBtn.onclick = () => window.adminSearchUsers();
      if (searchInput) {
        searchInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') window.adminSearchUsers();
        });
      }

      const tbody = document.getElementById('adminUsersTbody');
      if (tbody) {
        const updateRowDirty = (tr) => {
          const scoreInput = tr.querySelector('.admin-input-score');
          const vipChk = tr.querySelector('.admin-chk-vip');
          const vipTxt = vipChk && vipChk.parentElement ? vipChk.parentElement.querySelector('span') : null;
          const roleSel = tr.querySelector('.admin-sel-role');
          const banChk = tr.querySelector('.admin-chk-banned');
          const banTxt = tr.querySelector('.admin-ban-txt');
          const saveBtn = tr.querySelector('.admin-save-btn');
          if (!scoreInput || !vipChk || !roleSel || !banChk || !saveBtn) return;
          if (vipTxt) vipTxt.textContent = vipChk.checked ? '已开' : '关闭';
          if (banTxt) banTxt.textContent = banChk.checked ? '封禁' : '正常';
          const curScore = parseInt(scoreInput.value, 10);
          const origScore = parseInt(tr.dataset.origScore, 10);
          const curVip = vipChk.checked ? '1' : '0';
          const curRole = roleSel.value;
          const curBan = banChk.checked ? '1' : '0';
          const changed = isSuper
            ? ((Number.isFinite(curScore) && curScore !== origScore)
              || curVip !== tr.dataset.origVip
              || curRole !== tr.dataset.origRole
              || curBan !== tr.dataset.origBanned)
            : (curVip !== tr.dataset.origVip);
          saveBtn.disabled = !changed;
          saveBtn.classList.toggle('dirty', changed);
          saveBtn.textContent = changed ? '保存*' : '保存';
        };

        tbody.addEventListener('input', (e) => {
          const tr = e.target.closest('tr[data-username]');
          if (tr) updateRowDirty(tr);
        });
        tbody.addEventListener('change', (e) => {
          const tr = e.target.closest('tr[data-username]');
          if (tr) updateRowDirty(tr);
        });
        tbody.addEventListener('click', async (e) => {
          const btn = e.target.closest('.admin-save-btn');
          if (!btn || btn.disabled) return;
          const tr = btn.closest('tr[data-username]');
          if (!tr) return;
          const username = tr.dataset.username;
          const vipChk = tr.querySelector('.admin-chk-vip');
          const roleSel = tr.querySelector('.admin-sel-role');
          const banChk = tr.querySelector('.admin-chk-banned');
          const vip = !!(vipChk && vipChk.checked);
          const role = roleSel ? roleSel.value : tr.dataset.origRole;
          const banned = !!(banChk && banChk.checked);
          const payload = isSuper ? { username, vip, role, banned } : { username, vip };
          if (isSuper) {
            const score = parseInt(tr.querySelector('.admin-input-score').value, 10);
            if (!Number.isFinite(score)) {
              showNotification('积分必须是有效整数', 'error');
              return;
            }
            payload.score = score;
          }
          btn.disabled = true;
          btn.textContent = '保存中...';
          try {
            const r = await authFetch('/api/admin/user', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload)
            });
            const d = await r.json().catch(() => ({}));
            if (d.ok) {
              showNotification(`已保存 ${username} 的修改`, 'success', 1800);
              if (d.user && d.user.score !== undefined) tr.dataset.origScore = String(d.user.score);
              else if (payload.score !== undefined) tr.dataset.origScore = String(payload.score);
              tr.dataset.origVip = (d.user ? d.user.vip : vip) ? '1' : '0';
              const savedRole = d.user ? d.user.role : role;
              tr.dataset.origRole = savedRole === 'superadmin' ? 'superadmin' : (savedRole === 'admin' ? 'admin' : 'user');
              const savedBan = d.user && d.user.banned !== undefined ? !!d.user.banned : banned;
              tr.dataset.origBanned = savedBan ? '1' : '0';
              const banTag = tr.querySelector('.admin-banned-tag');
              if (banTag) banTag.style.display = savedBan ? '' : 'none';
              updateRowDirty(tr);
            } else {
              showNotification(d.message || '保存失败', 'error');
              updateRowDirty(tr);
            }
          } catch (_) {
            showNotification('网络错误，保存失败', 'error');
            updateRowDirty(tr);
          }
        });
      }
    } catch (_) {
      body.innerHTML = '<div class="site-stats-empty">加载失败</div>';
    }
  }

  function formatUptime(seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}天 ${h}小时 ${m}分`;
    if (h > 0) return `${h}小时 ${m}分`;
    return `${m}分 ${s % 60}秒`;
  }

  async function renderAdminStats(body) {
    body.innerHTML = '<div class="site-stats-empty">正在加载运营概览...</div>';
    try {
      const res = await authFetch('/api/admin/stats');
      const data = await res.json().catch(() => ({}));
      if (!data.ok) {
        body.innerHTML = `<div class="site-stats-empty">${escapeHtml(data.message || '无权限')}</div>`;
        return;
      }
      const st = data.stats || data;
      const onlineWs = Number(st.onlineWs ?? st.wsConnections ?? st.onlineCount ?? 0) || 0;
      const totalUsers = Number(st.totalUsers ?? 0) || 0;
      const todayReg = Number(st.todayRegistrations ?? st.todayNewUsers ?? 0) || 0;
      const todayGames = Number(st.todayRecords ?? st.todayGames ?? st.todayMatches ?? 0) || 0;
      const bannedUsers = Number(st.bannedUsers ?? 0) || 0;
      const memMb = st.memoryMb ?? (st.memory && (st.memory.rssMb ?? st.memory.heapUsedMb)) ?? '-';
      const uptimeSec = st.uptimeSec ?? st.uptimeSeconds ?? st.uptime ?? 0;

      const gamesObj = st.games || {};
      const gameOrder = [
        { key: 'huolong', label: '🃏 攉龙' },
        { key: 'go', label: '⚫ 围棋' },
        { key: 'xiangqi', label: '♟️ 中国象棋' },
        { key: 'gomoku', label: '⚪ 五子棋' }
      ];
      const gamesHtml = gameOrder.map(g => {
        const info = Array.isArray(gamesObj)
          ? (gamesObj.find(x => x && x.game === g.key) || {})
          : (gamesObj[g.key] || {});
        const activeRooms = Number(info.activeRooms ?? info.rooms ?? 0) || 0;
        const players = Number(info.onlinePlayers ?? info.players ?? info.online ?? 0) || 0;
        return `<div class="admin-game-card">
          <span style="font-weight:bold;">${g.label}</span>
          <span class="site-stats-dim" style="font-size:12px;">活跃房 <b class="site-stats-accent">${activeRooms}</b> · 在线 <b class="score-pos">${players}</b> 人</span>
        </div>`;
      }).join('');

      body.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <span class="site-stats-dim" style="font-size:12px;">实时服务器与业务运行指标</span>
          <button type="button" class="site-stats-btn" id="adminStatsRefreshBtn">刷新数据</button>
        </div>
        <div class="admin-stats-grid">
          <div class="admin-stat-card">
            <div class="admin-stat-label">当前在线 WS</div>
            <div class="admin-stat-val is-pos">${onlineWs}</div>
          </div>
          <div class="admin-stat-card">
            <div class="admin-stat-label">总注册用户</div>
            <div class="admin-stat-val">${totalUsers}</div>
          </div>
          <div class="admin-stat-card">
            <div class="admin-stat-label">今日新注册</div>
            <div class="admin-stat-val is-accent">+${todayReg}</div>
          </div>
          <div class="admin-stat-card">
            <div class="admin-stat-label">今日完局数</div>
            <div class="admin-stat-val">${todayGames}</div>
          </div>
          <div class="admin-stat-card">
            <div class="admin-stat-label">封禁账号数</div>
            <div class="admin-stat-val is-neg">${bannedUsers}</div>
          </div>
          <div class="admin-stat-card">
            <div class="admin-stat-label">内存 / 运行时长</div>
            <div class="admin-stat-val" style="font-size:16px;">${escapeHtml(String(memMb))} MB</div>
            <div class="admin-stat-sub">已运行 ${escapeHtml(formatUptime(uptimeSec))}</div>
          </div>
        </div>
        <div class="site-stats-accent" style="font-size:12px;margin-bottom:8px;">各游戏实时活跃情况</div>
        <div class="admin-games-grid">${gamesHtml}</div>`;

      const refBtn = document.getElementById('adminStatsRefreshBtn');
      if (refBtn) refBtn.onclick = () => renderAdminStats(body);
    } catch (_) {
      body.innerHTML = '<div class="site-stats-empty">加载运营数据失败</div>';
    }
  }

  async function renderAdminAnnouncement(body) {
    body.innerHTML = '<div class="site-stats-empty">正在加载全站公告...</div>';
    try {
      const res = await fetch('/api/announcement', { credentials: 'include' });
      const data = await res.json().catch(() => ({}));
      const ann = (data && data.announcement) ? data.announcement : data;
      const enabled = !!(ann && ann.enabled);
      const text = (ann && ann.text) ? String(ann.text) : '';
      const updatedAt = ann && ann.updatedAt ? formatTime(ann.updatedAt) : '尚未发布';

      body.innerHTML = `
        <div class="admin-ann-box">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
            <label class="admin-vip-lbl site-stats-accent" style="font-size:13px;">
              <input type="checkbox" id="adminAnnEnabled"${enabled ? ' checked' : ''}>
              <span>开启全站公告横幅</span>
            </label>
            <span class="site-stats-dim" style="font-size:11px;">上次更新：${escapeHtml(updatedAt)}</span>
          </div>
          <textarea id="adminAnnText" class="admin-ann-textarea" maxlength="300" placeholder="请输入全站公告内容（最多 300 字，开启后将在登录页与四大游戏大厅顶部展示）...">${escapeHtml(text)}</textarea>
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <span id="adminAnnCount" class="site-stats-dim" style="font-size:12px;">${text.length} / 300 字</span>
            <button type="button" class="site-stats-btn dirty" id="adminAnnSaveBtn" style="padding:8px 18px;">发布 / 保存公告</button>
          </div>
        </div>`;

      const textarea = document.getElementById('adminAnnText');
      const countEl = document.getElementById('adminAnnCount');
      const saveBtn = document.getElementById('adminAnnSaveBtn');
      if (textarea && countEl) {
        textarea.addEventListener('input', () => {
          countEl.textContent = `${textarea.value.length} / 300 字`;
        });
      }
      if (saveBtn) {
        saveBtn.onclick = async () => {
          const isEnabled = !!(document.getElementById('adminAnnEnabled')?.checked);
          const content = (textarea?.value || '').trim();
          if (content.length > 300) {
            showNotification('公告内容不能超过 300 字', 'error');
            return;
          }
          if (isEnabled && !content) {
            showNotification('开启公告时请填写公告内容', 'error');
            return;
          }
          saveBtn.disabled = true;
          saveBtn.textContent = '保存中...';
          try {
            const r = await authFetch('/api/admin/announcement', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ enabled: isEnabled, text: content })
            });
            const d = await r.json().catch(() => ({}));
            if (d.ok) {
              try { sessionStorage.removeItem(ANN_DISMISS_KEY); } catch (_) {}
              showNotification(isEnabled ? '全站公告已发布并生效' : '已关闭全站公告', 'success', 2200);
              initSiteAnnouncement(true);
              renderAdminAnnouncement(body);
            } else {
              showNotification(d.message || '保存公告失败', 'error');
              saveBtn.disabled = false;
              saveBtn.textContent = '发布 / 保存公告';
            }
          } catch (_) {
            showNotification('网络错误，保存失败', 'error');
            saveBtn.disabled = false;
            saveBtn.textContent = '发布 / 保存公告';
          }
        };
      }
    } catch (_) {
      body.innerHTML = '<div class="site-stats-empty">加载公告失败</div>';
    }
  }

  async function renderAdminFeedbacks(body) {
    body.innerHTML = '<div class="site-stats-empty">正在加载玩家反馈...</div>';
    try {
      const res = await authFetch('/api/admin/feedbacks?limit=30');
      const data = await res.json();
      if (!data.ok) {
        body.innerHTML = `<div class="site-stats-empty">${escapeHtml(data.message || '无权限')}</div>`;
        return;
      }
      const list = data.feedbacks || [];
      if (!list.length) {
        body.innerHTML = '<div class="site-stats-empty">暂无玩家反馈</div>';
        return;
      }
      body.innerHTML = list.map(f => `<div class="admin-feedback-card">
        <div class="admin-feedback-head">#${f.id} · ${escapeHtml(f.username)} · ${escapeHtml(formatTime(f.createdAt))}</div>
        <div class="admin-feedback-body">${escapeHtml(f.message)}</div>
        ${f.images && f.images.length ? `<div class="admin-feedback-meta">附图 ${f.images.length} 张</div>` : ''}
      </div>`).join('');
    } catch (_) {
      body.innerHTML = '<div class="site-stats-empty">加载失败</div>';
    }
  }

  async function renderAdminSecurity(body) {
    body.innerHTML = '<div class="site-stats-empty">正在加载安全审计数据...</div>';
    try {
      const res = await authFetch('/api/admin/security');
      const data = await res.json().catch(() => ({}));
      if (!data.ok || !data.security) {
        body.innerHTML = `<div class="site-stats-empty">${escapeHtml(data.message || '暂无安全审计数据')}</div>`;
        return;
      }
      const s = data.security;
      const highList = Array.isArray(s.highRiskUsers) ? s.highRiskUsers : [];
      const events = Array.isArray(s.recentEvents) ? s.recentEvents : [];

      const highRiskHtml = highList.length
        ? `<div class="site-stats-summary" style="margin-bottom:8px;"><b>高风险账号（近 ${Number(s.windowMinutes) || 10} 分钟风险分 ≥ 20）</b></div>
          <div class="admin-table-wrap" style="margin-bottom:14px;"><table class="site-stats-table">
            <thead><tr><th>账号</th><th>风险分</th><th>触发次数</th><th>最近类型</th><th>最近时间</th></tr></thead>
            <tbody>${highList.map(u => `<tr>
              <td>${escapeHtml(u.username)}</td>
              <td class="score-neg">${Number(u.score) || 0}</td>
              <td>${Number(u.hits) || 0}</td>
              <td>${escapeHtml(u.lastType || '-')}</td>
              <td class="site-stats-dim">${escapeHtml(formatTime(u.lastAt))}</td>
            </tr>`).join('')}</tbody>
          </table></div>`
        : '';

      const eventsHtml = events.length
        ? `<div class="admin-table-wrap"><table class="site-stats-table">
            <thead><tr><th>时间</th><th>账号</th><th>游戏</th><th>事件类型</th><th>详情</th><th>分值</th></tr></thead>
            <tbody>${events.map(ev => `<tr>
              <td class="site-stats-dim" style="white-space:nowrap;">${escapeHtml(formatTime(ev.ts))}</td>
              <td>${escapeHtml(ev.username || '-')}</td>
              <td>${escapeHtml(GAME_LABELS[ev.game] || ev.game || '-')}</td>
              <td><code>${escapeHtml(ev.type || '-')}</code></td>
              <td title="${escapeHtml(ev.detail || '')}" style="max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(ev.detail || '-')}</td>
              <td class="score-neg">+${Number(ev.weight) || 0}</td>
            </tr>`).join('')}</tbody>
          </table></div>`
        : '<div class="site-stats-empty">近 10 分钟内无异常或作弊拦截记录，系统运行正常</div>';

      body.innerHTML = `<div class="admin-stats-grid">
        <div class="admin-stat-card">
          <div class="admin-stat-label">近${Number(s.windowMinutes) || 10}分钟拦截</div>
          <div class="admin-stat-val ${s.recentAlerts10m > 0 ? 'is-neg' : 'is-pos'}">${Number(s.recentAlerts10m) || 0}</div>
          <div class="admin-stat-sub">累计记录 ${Number(s.totalEvents) || 0} 次</div>
        </div>
        <div class="admin-stat-card">
          <div class="admin-stat-label">高风险账号数</div>
          <div class="admin-stat-val ${highList.length > 0 ? 'is-accent' : ''}">${highList.length}</div>
          <div class="admin-stat-sub">强踢阈值 ${Number(s.kickThreshold) || 100} 分</div>
        </div>
        <div class="admin-stat-card">
          <div class="admin-stat-label">自动强踢次数</div>
          <div class="admin-stat-val ${s.kickedCount > 0 ? 'is-neg' : ''}">${Number(s.kickedCount) || 0}</div>
          <div class="admin-stat-sub">${s.autoKick ? '自动风控已开启' : '仅记录不强踢'}</div>
        </div>
      </div>${highRiskHtml}${eventsHtml}`;
    } catch (_) {
      body.innerHTML = '<div class="site-stats-empty">加载安全审计数据失败</div>';
    }
  }

  function openAdminModal(tab = 'users') {
    if (!getAdminEnabledFromSession()) {
      showNotification('仅管理员可访问', 'error');
      return;
    }
    const isSuperAdmin = getSuperAdminEnabledFromSession();
    if (!isSuperAdmin && tab !== 'users') tab = 'users';
    const overlay = ensureAdminModalDom();
    overlay.dataset.tab = tab;
    overlay.classList.add('show');
    ['adminTabStats', 'adminTabAnnouncement', 'adminTabFeedbacks', 'adminTabSecurity'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = isSuperAdmin ? '' : 'none';
    });
    document.getElementById('adminTabUsers').classList.toggle('active', tab === 'users');
    document.getElementById('adminTabStats').classList.toggle('active', tab === 'stats');
    document.getElementById('adminTabAnnouncement').classList.toggle('active', tab === 'announcement');
    document.getElementById('adminTabFeedbacks').classList.toggle('active', tab === 'feedbacks');
    const secTabBtn = document.getElementById('adminTabSecurity');
    if (secTabBtn) secTabBtn.classList.toggle('active', tab === 'security');
    const hint = document.getElementById('adminFootHint');
    if (hint) {
      hint.textContent = tab === 'users'
        ? (isSuperAdmin
          ? '提示：修改积分、VIP、角色或封禁状态后，点击右侧「保存」生效'
          : '提示：勾选或取消 VIP 后，点击右侧「保存」生效')
        : (tab === 'announcement'
          ? '提示：公告保存后立即在登录页与四大游戏大厅顶部生效'
          : (tab === 'security' ? '提示：实时监控高频发包、跨站 WS、伪造牌型、AI 刷算力与图片魔数校验' : ''));
    }
    const body = document.getElementById('adminModalBody');
    if (tab === 'stats') renderAdminStats(body);
    else if (tab === 'announcement') renderAdminAnnouncement(body);
    else if (tab === 'feedbacks') renderAdminFeedbacks(body);
    else if (tab === 'security') renderAdminSecurity(body);
    else renderAdminUsers(body);
  }

  function syncAdminEntryButtons(isAdminOverride) {
    const isAdmin = typeof isAdminOverride === 'boolean' ? isAdminOverride : getAdminEnabledFromSession();
    document.querySelectorAll('.admin-only-btn').forEach(el => {
      el.style.display = isAdmin ? '' : 'none';
    });
  }

  window.openAdminModal = (tab) => openAdminModal(tab || 'users');
  window.syncAdminEntryButtons = syncAdminEntryButtons;
  window.adminSearchUsers = () => {
    const q = (document.getElementById('adminSearchInput')?.value || '').trim();
    renderAdminUsers(document.getElementById('adminModalBody'), q);
  };

  // ===================== 全站公共 4 套主题切换弹窗 =====================
  const SITE_THEME_OPTIONS = [
    { id: 'dark', name: '深色墨韵', desc: '深邃沉稳，夜间护眼不刺眼', swatch: 'linear-gradient(135deg,#0d1b2a,#1b3a4b)' },
    { id: 'light', name: '浅色雅白', desc: '清朗通透，日间高对比易读', swatch: 'linear-gradient(135deg,#f7f8fa,#e6ebf2)' },
    { id: 'eye', name: '青绿护眼', desc: '豆沙柔绿，长时间对弈更舒适', swatch: 'linear-gradient(135deg,#dbead8,#c7dfc4)' },
    { id: 'yellow', name: '暖纸淡黄', desc: '宣纸米黄，温润复古棋牌感', swatch: 'linear-gradient(135deg,#f6ecd2,#ead9b0)' }
  ];

  function ensureThemeModalDom() {
    ensureStatsModalDom();
    let overlay = document.getElementById('siteThemeOverlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'siteThemeOverlay';
      overlay.innerHTML = `
        <div class="site-stats-box" style="width:460px;max-width:96vw;" onclick="event.stopPropagation()">
          <div class="site-stats-head">
            <div class="site-stats-title">🎨 背景主题设置</div>
            <button type="button" class="site-stats-close" id="siteThemeCloseBtn">×</button>
          </div>
          <div class="site-stats-body">
            <div class="site-theme-grid" id="siteThemeGrid"></div>
          </div>
          <div class="site-stats-foot">
            <span class="site-stats-foot-hint">点击主题卡片立即生效并自动保存至账号</span>
            <button type="button" class="site-stats-btn" id="siteThemeCloseFootBtn">关闭</button>
          </div>
        </div>`;
      overlay.addEventListener('click', () => overlay.classList.remove('show'));
      document.body.appendChild(overlay);
      document.getElementById('siteThemeCloseBtn').onclick = () => overlay.classList.remove('show');
      document.getElementById('siteThemeCloseFootBtn').onclick = () => overlay.classList.remove('show');
    }
    return overlay;
  }

  function selectSiteThemeOption(mode) {
    const m = applySiteTheme(mode);
    try {
      const u = getSiteUser();
      if (u) {
        u.theme = m;
        setSiteUser(u);
      }
    } catch (_) {}

    const grid = document.getElementById('siteThemeGrid');
    if (grid) {
      grid.querySelectorAll('.site-theme-card').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.themeMode === m);
      });
    }

    if (getSiteToken()) {
      authFetch('/api/huolong/theme', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: m })
      })
        .then(r => r.json().catch(() => ({})))
        .then(data => {
          if (data && data.ok) {
            showNotification('主题已切换并保存', 'success', 1600);
          }
        })
        .catch(() => {});
    } else {
      showNotification('主题已切换', 'success', 1400);
    }
  }

  function openThemeModal() {
    const overlay = ensureThemeModalDom();
    const grid = document.getElementById('siteThemeGrid');
    const current = getSiteTheme();
    if (grid) {
      grid.innerHTML = SITE_THEME_OPTIONS.map(opt => `
        <button type="button" class="site-theme-card${opt.id === current ? ' active' : ''}" data-theme-mode="${opt.id}">
          <span class="site-theme-swatch" style="background:${opt.swatch};"></span>
          <span class="site-theme-name">${escapeHtml(opt.name)}</span>
          <span class="site-theme-desc">${escapeHtml(opt.desc)}</span>
        </button>`).join('');
      grid.querySelectorAll('.site-theme-card').forEach(btn => {
        btn.onclick = () => selectSiteThemeOption(btn.dataset.themeMode);
      });
    }
    overlay.classList.add('show');
  }

  window.openThemeModal = openThemeModal;

  // ===================== 棋类游戏规则弹窗（动态加载 rules.md） =====================
  const _boardRulesCache = {};
  const BOARD_RULES_TITLES = {
    gomoku: '📜 五子棋游戏规则',
    xiangqi: '📜 中国象棋游戏规则',
    go: '📜 围棋游戏规则'
  };

  function formatSafeRulesMarkdown(md) {
    const lines = String(md || '').split(/\r?\n/);
    const out = [];
    let inList = false;
    const closeList = () => {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
    };
    const inlineFmt = (raw) => escapeHtml(raw)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code style="padding:1px 5px;border-radius:4px;background:var(--panel-field-bg,rgba(128,128,128,0.16));font-size:12px;">$1</code>');

    for (const line of lines) {
      const t = line.trim();
      if (!t) {
        closeList();
        continue;
      }
      if (t.startsWith('### ')) {
        closeList();
        out.push(`<h4 style="margin:12px 0 6px;color:var(--panel-title);font-size:14px;">${inlineFmt(t.slice(4))}</h4>`);
      } else if (t.startsWith('## ')) {
        closeList();
        out.push(`<h3 style="margin:14px 0 6px;color:var(--panel-title);font-size:15px;">${inlineFmt(t.slice(3))}</h3>`);
      } else if (t.startsWith('# ')) {
        closeList();
      } else if (t.startsWith('- ')) {
        if (!inList) {
          out.push('<ul style="margin:6px 0;padding-left:20px;line-height:1.7;">');
          inList = true;
        }
        out.push(`<li>${inlineFmt(t.slice(2))}</li>`);
      } else {
        closeList();
        out.push(`<p style="margin:6px 0;line-height:1.65;">${inlineFmt(t)}</p>`);
      }
    }
    closeList();
    return out.join('');
  }

  function ensureBoardRulesModalDom() {
    ensureStatsModalDom();
    let overlay = document.getElementById('siteRulesOverlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'siteRulesOverlay';
      overlay.innerHTML = `
        <div class="site-stats-box" style="width:540px;max-width:96vw;" onclick="event.stopPropagation()">
          <div class="site-stats-head">
            <div class="site-stats-title" id="siteRulesTitle">📜 游戏规则</div>
            <button type="button" class="site-stats-close" id="siteRulesCloseBtn">×</button>
          </div>
          <div class="site-stats-body" id="siteRulesBody" style="font-size:13px;"></div>
          <div class="site-stats-foot">
            <span class="site-stats-foot-hint">按 Esc 或点击遮罩关闭</span>
            <button type="button" class="site-stats-btn" id="siteRulesCloseFootBtn">关闭</button>
          </div>
        </div>`;
      overlay.addEventListener('click', () => overlay.classList.remove('show'));
      document.body.appendChild(overlay);
      document.getElementById('siteRulesCloseBtn').onclick = () => overlay.classList.remove('show');
      document.getElementById('siteRulesCloseFootBtn').onclick = () => overlay.classList.remove('show');
    }
    return overlay;
  }

  async function openBoardRulesModal(game) {
    const g = String(game || '').trim().toLowerCase();
    if (!BOARD_RULES_TITLES[g]) return;
    const overlay = ensureBoardRulesModalDom();
    const titleEl = document.getElementById('siteRulesTitle');
    const bodyEl = document.getElementById('siteRulesBody');
    if (titleEl) titleEl.textContent = BOARD_RULES_TITLES[g];
    overlay.classList.add('show');

    if (_boardRulesCache[g]) {
      if (bodyEl) bodyEl.innerHTML = _boardRulesCache[g];
      return;
    }
    if (bodyEl) bodyEl.innerHTML = '<div class="site-stats-empty">正在加载规则说明...</div>';
    try {
      const res = await fetch(`/${g}/rules.md`, { credentials: 'include' });
      if (!res.ok) throw new Error('加载失败');
      const md = await res.text();
      const html = formatSafeRulesMarkdown(md) || '<div class="site-stats-empty">暂无规则说明</div>';
      _boardRulesCache[g] = html;
      if (bodyEl) bodyEl.innerHTML = html;
    } catch (_) {
      if (bodyEl) bodyEl.innerHTML = '<div class="site-stats-empty">规则加载失败，请稍后重试</div>';
    }
  }

  window.openBoardRulesModal = openBoardRulesModal;

  // ===================== 好友系统与约战弹窗（NF-1） =====================
  let _friendsTab = 'list'; // list | pending | add
  let _friendsData = { friends: [], incoming: [], outgoing: [], pendingCount: 0 };
  let _inviteBarTimer = null;
  let _activeInvite = null;

  function ensureFriendsStyles() {
    if (document.getElementById('siteFriendsStyle')) return;
    const style = document.createElement('style');
    style.id = 'siteFriendsStyle';
    style.textContent = `
      .friends-entry-btn { position: relative; }
      .friends-entry-btn.has-red-dot::after {
        content: '';
        position: absolute;
        top: 2px;
        right: 2px;
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #ef4444;
        box-shadow: 0 0 0 2px var(--panel-bg, #121826);
      }
      .site-friends-overlay {
        position: fixed;
        inset: 0;
        background: var(--panel-overlay, rgba(0, 0, 0, 0.58));
        backdrop-filter: blur(5px);
        -webkit-backdrop-filter: blur(5px);
        display: none;
        align-items: center;
        justify-content: center;
        z-index: 14000;
        padding: 12px;
      }
      .site-friends-overlay.show { display: flex; }
      .site-friends-box {
        width: min(500px, 95vw);
        max-height: 88dvh;
        display: flex;
        flex-direction: column;
        background: var(--panel-bg, #161d2e);
        border: 1px solid var(--panel-border, rgba(207, 169, 78, 0.45));
        border-radius: 14px;
        color: var(--panel-text, #f1f5f9);
        box-shadow: 0 20px 48px var(--panel-shadow, rgba(0, 0, 0, 0.48));
        overflow: hidden;
      }
      .site-friends-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 16px;
        border-bottom: 1px solid var(--panel-divider, rgba(128, 128, 128, 0.22));
      }
      .site-friends-title {
        font-size: 16px;
        font-weight: 700;
        color: var(--panel-title, var(--gold-light, #f2d06b));
      }
      .site-friends-close {
        border: 1px solid var(--panel-btn-border, rgba(128, 128, 128, 0.35));
        background: var(--panel-btn-bg, transparent);
        color: var(--panel-text, inherit);
        border-radius: 6px;
        padding: 4px 10px;
        cursor: pointer;
        font-size: 12px;
      }
      .site-friends-tabs {
        display: flex;
        gap: 6px;
        padding: 10px 14px 6px;
      }
      .site-friends-tab {
        flex: 1;
        padding: 7px 6px;
        border-radius: 8px;
        border: 1px solid var(--panel-field-border, rgba(128, 128, 128, 0.28));
        background: var(--panel-field-bg, rgba(128, 128, 128, 0.08));
        color: var(--panel-text, inherit);
        cursor: pointer;
        font-size: 12.5px;
      }
      .site-friends-tab.active {
        background: var(--panel-btn-bg, rgba(207, 169, 78, 0.24));
        border-color: var(--panel-border, rgba(207, 169, 78, 0.65));
        color: var(--panel-title, var(--gold-light, #f2d06b));
        font-weight: 700;
      }
      .site-friends-body {
        padding: 8px 14px 14px;
        overflow-y: auto;
        flex: 1;
        min-height: 160px;
      }
      .sf-row {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 10px;
        margin-bottom: 7px;
        border-radius: 10px;
        background: var(--panel-field-bg, rgba(128, 128, 128, 0.08));
        border: 1px solid var(--panel-field-border, rgba(128, 128, 128, 0.2));
      }
      .sf-dot {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        flex-shrink: 0;
        background: #94a3b8;
      }
      .sf-dot.online { background: #22c55e; box-shadow: 0 0 6px rgba(34, 197, 94, 0.6); }
      .sf-info { flex: 1; min-width: 0; }
      .sf-name {
        font-size: 13.5px;
        font-weight: 600;
        color: var(--panel-text, inherit);
        cursor: pointer;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .sf-sub { font-size: 11px; color: var(--panel-dim, #94a3b8); margin-top: 2px; }
      .sf-actions { display: flex; gap: 5px; flex-shrink: 0; flex-wrap: wrap; justify-content: flex-end; }
      .sf-btn {
        padding: 4px 9px;
        font-size: 11.5px;
        border-radius: 6px;
        cursor: pointer;
        border: 1px solid var(--panel-btn-border, rgba(128, 128, 128, 0.35));
        background: var(--panel-btn-bg, rgba(207, 169, 78, 0.16));
        color: var(--panel-title, var(--panel-text, inherit));
        white-space: nowrap;
      }
      .sf-btn.danger { color: #ef4444; border-color: rgba(239, 68, 68, 0.45); background: rgba(239, 68, 68, 0.1); }
      .sf-search-row { display: flex; gap: 8px; margin-bottom: 10px; }
      .sf-input {
        flex: 1;
        min-width: 0;
        padding: 7px 10px;
        border-radius: 8px;
        border: 1px solid var(--panel-field-border, rgba(128, 128, 128, 0.32));
        background: var(--panel-field-bg, rgba(128, 128, 128, 0.08));
        color: var(--panel-text, inherit);
        font-size: 13px;
      }
      .sf-empty { text-align: center; padding: 24px 8px; font-size: 12.5px; color: var(--panel-dim, #94a3b8); }
      .sf-invite-select {
        padding: 3px 5px;
        border-radius: 6px;
        font-size: 11px;
        border: 1px solid var(--panel-field-border, rgba(128, 128, 128, 0.32));
        background: var(--panel-field-bg, rgba(128, 128, 128, 0.1));
        color: var(--panel-text, inherit);
      }
      .site-invite-toast {
        position: fixed;
        top: 14px;
        left: 50%;
        transform: translateX(-50%);
        width: min(420px, 94vw);
        background: var(--panel-bg, #161d2e);
        border: 1.5px solid var(--panel-border, rgba(207, 169, 78, 0.65));
        color: var(--panel-text, #f1f5f9);
        border-radius: 12px;
        padding: 10px 14px;
        box-shadow: 0 12px 32px var(--panel-shadow, rgba(0, 0, 0, 0.45));
        z-index: 15000;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        font-size: 13px;
      }
      .site-invite-toast-btns { display: flex; gap: 6px; }
    `;
    document.head.appendChild(style);
  }

  function formatLastSeen(ts) {
    if (!ts) return '离线';
    const diffSec = Math.max(0, Math.floor((Date.now() - Number(ts)) / 1000));
    if (diffSec < 60) return '刚刚在线';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前在线`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前在线`;
    return `${Math.floor(diffSec / 86400)} 天前在线`;
  }

  function updateFriendsBadge(count) {
    const hasPending = Number(count) > 0;
    document.querySelectorAll('#siteFriendsBtn, .friends-entry-btn').forEach(btn => {
      btn.classList.toggle('has-red-dot', hasPending);
    });
    const tabBtn = document.getElementById('sfTabPending');
    if (tabBtn) tabBtn.textContent = hasPending ? `待处理 (${count})` : '待处理';
  }

  function injectFriendsEntryButton() {
    if (!getSiteToken()) return;
    if (document.getElementById('siteFriendsBtn')) return;
    
    // 优先尝试注入到 lobby 社交组容器
    var socialSlot = document.getElementById('lobbySlotSocial');
    if (socialSlot) {
      ensureFriendsStyles();
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'siteFriendsBtn';
      btn.className = 'btn-rules lobby-item-btn friends-entry-btn';
      btn.textContent = '👥 好友';
      btn.addEventListener('click', function() { openFriendsModal('list'); closeLobbyMorePanelIfDefined(); });
      socialSlot.appendChild(btn);
      return;
    }
    
    // 回退：原有逻辑（注入到 dailyCheckinBtn 之后）
    var checkinBtn = document.getElementById('dailyCheckinBtn') || document.querySelector('.checkin-entry-btn');
    if (!checkinBtn || !checkinBtn.parentNode) return;
    ensureFriendsStyles();
    var btn2 = document.createElement('button');
    btn2.type = 'button';
    btn2.id = 'siteFriendsBtn';
    btn2.className = checkinBtn.className.replace(/\bcheckin-entry-btn\b/g, '').replace(/\bhas-red-dot\b/g, '').trim() + ' friends-entry-btn';
    btn2.textContent = '👥 好友';
    btn2.addEventListener('click', function() { openFriendsModal('list'); });
    checkinBtn.after(btn2);
  }
  
  function closeLobbyMorePanelIfDefined() {
    try {
      if (typeof closeLobbyMorePanel === 'function') {
        closeLobbyMorePanel();
      }
    } catch (_) {}
  }

  async function refreshFriendsData() {
    if (!getSiteToken()) return null;
    try {
      const res = await authFetch('/api/friends');
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) return null;
      _friendsData = data;
      updateFriendsBadge(data.pendingCount || 0);
      return data;
    } catch (_) {
      return null;
    }
  }

  function ensureFriendsModal() {
    let overlay = document.getElementById('siteFriendsOverlay');
    if (overlay) return overlay;
    ensureFriendsStyles();
    overlay = document.createElement('div');
    overlay.id = 'siteFriendsOverlay';
    overlay.className = 'site-friends-overlay';
    overlay.innerHTML = `
      <div class="site-friends-box" role="dialog" aria-label="好友系统">
        <div class="site-friends-head">
          <div class="site-friends-title">👥 好友与约战</div>
          <button type="button" class="site-friends-close" id="sfCloseBtn">关闭</button>
        </div>
        <div class="site-friends-tabs">
          <button type="button" class="site-friends-tab" data-sf-tab="list" id="sfTabList">好友列表</button>
          <button type="button" class="site-friends-tab" data-sf-tab="pending" id="sfTabPending">待处理</button>
          <button type="button" class="site-friends-tab" data-sf-tab="add" id="sfTabAdd">添加好友</button>
        </div>
        <div class="site-friends-body" id="sfBody"></div>
      </div>
    `;
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.classList.remove('show');
    });
    document.body.appendChild(overlay);
    overlay.querySelector('#sfCloseBtn').addEventListener('click', () => overlay.classList.remove('show'));
    overlay.querySelectorAll('[data-sf-tab]').forEach(tab => {
      tab.addEventListener('click', () => {
        _friendsTab = tab.dataset.sfTab;
        renderFriendsModalBody();
      });
    });
    return overlay;
  }

  function currentLobbyGameKey() {
    const p = (location.pathname || '').toLowerCase();
    if (p.includes('/gomoku/')) return 'gomoku';
    if (p.includes('/xiangqi/')) return 'xiangqi';
    if (p.includes('/go/')) return 'go';
    return 'huolong';
  }

  function renderFriendsModalBody() {
    const overlay = ensureFriendsModal();
    overlay.querySelectorAll('[data-sf-tab]').forEach(tab => {
      tab.classList.toggle('active', tab.dataset.sfTab === _friendsTab);
    });
    const body = overlay.querySelector('#sfBody');
    if (!body) return;

    if (_friendsTab === 'list') {
      const list = _friendsData.friends || [];
      if (list.length === 0) {
        body.innerHTML = '<div class="sf-empty">暂无好友，切到「添加好友」搜索玩家名添加吧！</div>';
        return;
      }
      const defGame = currentLobbyGameKey();
      body.innerHTML = list.map(f => {
        const sub = f.online
          ? (f.roomId ? `在线 · ${escapeHtml(f.gameLabel || '')} ${f.roomId}号房${f.status === 'playing' ? '（对局中）' : ''}` : `在线 · ${escapeHtml(f.gameLabel || '大厅')}`)
          : escapeHtml(formatLastSeen(f.lastSeenAt));
        const vipMark = f.vip ? ' 👑' : '';
        const inviteHtml = f.online
          ? `<select class="sf-invite-select" data-sf-game="${escapeHtml(f.username)}" aria-label="选择约战游戏">
               <option value="huolong" ${defGame === 'huolong' ? 'selected' : ''}>攉龙</option>
               <option value="gomoku" ${defGame === 'gomoku' ? 'selected' : ''}>五子棋</option>
               <option value="xiangqi" ${defGame === 'xiangqi' ? 'selected' : ''}>象棋</option>
               <option value="go" ${defGame === 'go' ? 'selected' : ''}>围棋</option>
             </select>
             <button type="button" class="sf-btn" data-sf-invite="${escapeHtml(f.username)}">⚔️ 约战</button>`
          : '';
        return `
          <div class="sf-row">
            <span class="sf-dot ${f.online ? 'online' : ''}"></span>
            ${renderAvatarHtml(f.avatar, { username: f.username, vip: f.vip, size: 30 })}
            <div class="sf-info">
              <div class="sf-name" data-sf-summary="${escapeHtml(f.username)}" title="点击查看战绩摘要">${escapeHtml(f.username)}${vipMark} ${renderRankBadge(f.rank || f.score)}</div>
              <div class="sf-sub">${sub}</div>
            </div>
            <div class="sf-actions">
              ${inviteHtml}
              <button type="button" class="sf-btn danger" data-sf-remove="${escapeHtml(f.username)}">删除</button>
            </div>
          </div>`;
      }).join('');

      body.querySelectorAll('[data-sf-summary]').forEach(el => {
        el.addEventListener('click', () => showFriendSummaryToast(el.dataset.sfSummary));
      });
      body.querySelectorAll('[data-sf-invite]').forEach(btn => {
        btn.addEventListener('click', () => {
          const target = btn.dataset.sfInvite;
          const sel = Array.from(body.querySelectorAll('.sf-invite-select')).find(s => s.dataset.sfGame === target);
          sendFriendBattleInvite(target, sel ? sel.value : 'huolong');
        });
      });
      body.querySelectorAll('[data-sf-remove]').forEach(btn => {
        btn.addEventListener('click', () => removeFriendAction(btn.dataset.sfRemove));
      });
      return;
    }

    if (_friendsTab === 'pending') {
      const incoming = _friendsData.incoming || [];
      const outgoing = _friendsData.outgoing || [];
      if (incoming.length === 0 && outgoing.length === 0) {
        body.innerHTML = '<div class="sf-empty">暂无待处理的好友请求</div>';
        return;
      }
      const inHtml = incoming.map(r => `
        <div class="sf-row">
          <div class="sf-info">
            <div class="sf-name">${escapeHtml(r.username)} ${renderRankBadge(r.rank || r.score)}</div>
            <div class="sf-sub">请求添加你为好友</div>
          </div>
          <div class="sf-actions">
            <button type="button" class="sf-btn" data-sf-acc="${escapeHtml(r.username)}">同意</button>
            <button type="button" class="sf-btn danger" data-sf-rej="${escapeHtml(r.username)}">拒绝</button>
          </div>
        </div>`).join('');
      const outHtml = outgoing.map(r => `
        <div class="sf-row">
          <div class="sf-info">
            <div class="sf-name">${escapeHtml(r.username)} ${renderRankBadge(r.rank || r.score)}</div>
            <div class="sf-sub">等待对方确认…</div>
          </div>
        </div>`).join('');
      body.innerHTML = `${inHtml}${outHtml}`;
      body.querySelectorAll('[data-sf-acc]').forEach(btn => {
        btn.addEventListener('click', () => respondFriendAction(btn.dataset.sfAcc, 'accept'));
      });
      body.querySelectorAll('[data-sf-rej]').forEach(btn => {
        btn.addEventListener('click', () => respondFriendAction(btn.dataset.sfRej, 'reject'));
      });
      return;
    }

    body.innerHTML = `
      <div class="sf-search-row">
        <input type="text" class="sf-input" id="sfSearchInput" maxlength="20" placeholder="输入玩家用户名搜索">
        <button type="button" class="sf-btn" id="sfSearchBtn">搜索</button>
      </div>
      <div id="sfSearchResults"><div class="sf-empty">输入关键词查找好友</div></div>
    `;
    const input = body.querySelector('#sfSearchInput');
    const runSearch = () => searchFriendCandidates(input.value);
    body.querySelector('#sfSearchBtn').addEventListener('click', runSearch);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(); });
  }

  async function searchFriendCandidates(keyword) {
    const out = document.getElementById('sfSearchResults');
    if (!out) return;
    const q = String(keyword || '').trim();
    if (!q) {
      out.innerHTML = '<div class="sf-empty">请输入玩家用户名</div>';
      return;
    }
    try {
      const res = await authFetch(`/api/friends/search?q=${encodeURIComponent(q)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        out.innerHTML = `<div class="sf-empty">${escapeHtml(data.message || '搜索失败')}</div>`;
        return;
      }
      const list = data.results || [];
      if (list.length === 0) {
        out.innerHTML = '<div class="sf-empty">未找到匹配的玩家</div>';
        return;
      }
      out.innerHTML = list.map(u => {
        let act = `<button type="button" class="sf-btn" data-sf-add="${escapeHtml(u.username)}">添加</button>`;
        if (u.relation === 'friend') act = '<span class="sf-sub">已是好友</span>';
        else if (u.relation === 'outgoing') act = '<span class="sf-sub">已申请</span>';
        else if (u.relation === 'incoming') act = `<button type="button" class="sf-btn" data-sf-acc="${escapeHtml(u.username)}">同意</button>`;
        return `
          <div class="sf-row">
            <span class="sf-dot ${u.online ? 'online' : ''}"></span>
            <div class="sf-info">
              <div class="sf-name">${escapeHtml(u.username)} ${renderRankBadge(u.rank || u.score)}</div>
              <div class="sf-sub">积分 ${Number(u.score) || 0}</div>
            </div>
            <div class="sf-actions">${act}</div>
          </div>`;
      }).join('');
      out.querySelectorAll('[data-sf-add]').forEach(btn => {
        btn.addEventListener('click', () => sendFriendReqAction(btn.dataset.sfAdd, q));
      });
      out.querySelectorAll('[data-sf-acc]').forEach(btn => {
        btn.addEventListener('click', () => respondFriendAction(btn.dataset.sfAcc, 'accept'));
      });
    } catch (_) {
      out.innerHTML = '<div class="sf-empty">网络异常，请稍后重试</div>';
    }
  }

  async function sendFriendReqAction(target, refreshQuery) {
    try {
      const res = await authFetch('/api/friends/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target })
      });
      const data = await res.json().catch(() => ({}));
      notifySafe(data.message || (data.ok ? '已发送请求' : '操作失败'), data.ok ? 'success' : 'error');
      await refreshFriendsData();
      if (refreshQuery) searchFriendCandidates(refreshQuery);
    } catch (_) {}
  }

  async function respondFriendAction(from, action) {
    try {
      const res = await authFetch('/api/friends/respond', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, action })
      });
      const data = await res.json().catch(() => ({}));
      notifySafe(data.message || (data.ok ? '操作成功' : '操作失败'), data.ok ? 'success' : 'error');
      await refreshFriendsData();
      renderFriendsModalBody();
    } catch (_) {}
  }

  async function removeFriendAction(target) {
    try {
      const res = await authFetch('/api/friends/remove', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target })
      });
      const data = await res.json().catch(() => ({}));
      notifySafe(data.message || '已删除', data.ok ? 'info' : 'error');
      await refreshFriendsData();
      renderFriendsModalBody();
    } catch (_) {}
  }

  async function showFriendSummaryToast(username) {
    try {
      const res = await authFetch(`/api/friends/${encodeURIComponent(username)}/summary`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.summary) return;
      const s = data.summary;
      notifySafe(`${s.username} · ${s.rank ? s.rank.name : ''} · 积分 ${s.score} · ${s.totalMatches} 场 / 胜率 ${s.winRate}%`, 'info', 3600);
    } catch (_) {}
  }

  async function sendFriendBattleInvite(target, game) {
    try {
      const res = await authFetch('/api/friends/invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target, game })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        notifySafe(data.message || '发起约战失败', 'error');
        return;
      }
      notifySafe(`已向 ${target} 发送 ${data.gameLabel} 约战，正在进入房间 ${data.roomId}…`, 'success', 2000);
      if (data.url) {
        setTimeout(() => { location.href = data.url; }, 300);
      }
    } catch (_) {}
  }

  function hideInviteToast() {
    if (_inviteBarTimer) { clearInterval(_inviteBarTimer); _inviteBarTimer = null; }
    _activeInvite = null;
    const el = document.getElementById('siteInviteToast');
    if (el) el.remove();
  }

  function showInviteToast(msg) {
    hideInviteToast();
    ensureFriendsStyles();
    _activeInvite = msg;
    const el = document.createElement('div');
    el.id = 'siteInviteToast';
    el.className = 'site-invite-toast';
    el.innerHTML = `
      <span>⚔️ <strong>${escapeHtml(_activeInvite.from)}</strong> 邀你来一局 <strong>${escapeHtml(_activeInvite.gameLabel || _activeInvite.game)}</strong>（<span id="siCountdown">--</span>s）</span>
      <span class="site-invite-toast-btns">
        <button type="button" class="sf-btn" id="siAccept">接受</button>
        <button type="button" class="sf-btn danger" id="siReject">拒绝</button>
      </span>`;
    el.querySelector('#siAccept').addEventListener('click', () => respondBattleInvite(_activeInvite.inviteId, true));
    el.querySelector('#siReject').addEventListener('click', () => respondBattleInvite(_activeInvite.inviteId, false));
    document.body.appendChild(el);
    const countdownEl = el.querySelector('#siCountdown');
    const tick = () => {
      if (!_activeInvite) return;
      const remain = Math.max(0, Math.ceil((_activeInvite.expiresAt - Date.now()) / 1000));
      if (remain <= 0) { hideInviteToast(); return; }
      countdownEl.textContent = remain;
    };
    tick();
    _inviteBarTimer = setInterval(tick, 1000);
  }

  async function respondBattleInvite(inviteId, accept) {
    hideInviteToast();
    try {
      const res = await authFetch('/api/friends/invite/respond', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteId, accept: !!accept })
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        notifySafe('登录状态已失效，请重新登录', 'error');
        return;
      }
      if (!res.ok || !data.ok) {
        notifySafe(data.message || '邀请已失效', 'error');
        return;
      }
      if (accept && data.url) {
        location.href = data.url;
      }
    } catch (_) {}
  }

  function notifySafe(text, type, duration) {
    if (typeof window.showNotification === 'function') {
      window.showNotification(text, type || 'info', duration || 2500);
    }
  }

  async function openFriendsModal(defaultTab) {
    if (!getSiteToken()) return;
    if (defaultTab) _friendsTab = defaultTab;
    const overlay = ensureFriendsModal();
    overlay.classList.add('show');
    await refreshFriendsData();
    renderFriendsModalBody();
  }

  function handleFriendWsMessage(msg) {
    if (!msg) return;
    if (msg.type === 'friendInvite') {
      showInviteToast(msg);
      return;
    }
    if (msg.type === 'friendInviteResult') {
      notifySafe(msg.message || (msg.accepted ? '好友已接受约战' : '好友拒绝了约战'), msg.accepted ? 'success' : 'info', 3000);
      return;
    }
    if (msg.type === 'friendNotice') {
      notifySafe(msg.message || '好友动态提醒', 'info', 3000);
      refreshFriendsData().then(() => {
        const ov = document.getElementById('siteFriendsOverlay');
        if (ov && ov.classList.contains('show')) renderFriendsModalBody();
      });
    }
  }

  window.openFriendsModal = openFriendsModal;
  window.handleFriendWsMessage = handleFriendWsMessage;

  // ===================== 观战系统与精彩对局（NF-2） =====================
  async function enterSpectateRoom(game, roomId) {
    try {
      const res = await authFetch('/api/roomAccess', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ game, roomId: Number(roomId), target: 'game' })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.token) {
        notifySafe(data.message || '无法进入观战', 'error');
        return;
      }
      location.href = `/${game}/game.html?roomId=${Number(roomId)}&t=${encodeURIComponent(data.token)}&spectate=1`;
    } catch (_) {
      notifySafe('网络异常，请稍后重试', 'error');
    }
  }

  function injectFeaturedSpectateButton() {
    if (!getSiteToken()) return;
    if (document.getElementById('siteFeaturedBtn')) return;
    
    // 优先尝试注入到 lobby 社交组容器
    var socialSlot = document.getElementById('lobbySlotSocial');
    if (socialSlot) {
      ensureFriendsStyles();
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'siteFeaturedBtn';
      btn.className = 'btn-rules lobby-item-btn featured-entry-btn';
      btn.textContent = '🔥 精彩对局';
      btn.addEventListener('click', function() { openSpectateFeaturedModal(); closeLobbyMorePanelIfDefined(); });
      socialSlot.appendChild(btn);
      return;
    }
    
    // 回退：原有逻辑
    var anchor = document.getElementById('siteFriendsBtn') || document.getElementById('dailyCheckinBtn');
    if (!anchor || !anchor.parentNode) return;
    ensureFriendsStyles();
    var btn2 = document.createElement('button');
    btn2.type = 'button';
    btn2.id = 'siteFeaturedBtn';
    btn2.className = anchor.className.replace(/\bfriends-entry-btn\b/g, '').replace(/\bcheckin-entry-btn\b/g, '').replace(/\bhas-red-dot\b/g, '').trim();
    btn2.textContent = '🔥 精彩对局';
    btn2.addEventListener('click', openSpectateFeaturedModal);
    anchor.after(btn2);
  }

  async function openSpectateFeaturedModal() {
    ensureFriendsStyles();
    let overlay = document.getElementById('siteFeaturedOverlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'siteFeaturedOverlay';
      overlay.className = 'site-friends-overlay';
      overlay.innerHTML = `
        <div class="site-friends-box" role="dialog" aria-label="精彩对局观战">
          <div class="site-friends-head">
            <div class="site-friends-title">🔥 精彩对局（实时观战）</div>
            <button type="button" class="site-friends-close" id="sftCloseBtn">关闭</button>
          </div>
          <div class="site-friends-body" id="sftBody"></div>
        </div>
      `;
      overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.classList.remove('show'); });
      document.body.appendChild(overlay);
      overlay.querySelector('#sftCloseBtn').addEventListener('click', () => overlay.classList.remove('show'));
    }
    overlay.classList.add('show');
    const body = overlay.querySelector('#sftBody');
    body.innerHTML = '<div class="sf-empty">正在加载进行中的对局…</div>';
    try {
      const res = await authFetch('/api/spectate/featured');
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        body.innerHTML = `<div class="sf-empty">${escapeHtml(data.message || '加载失败')}</div>`;
        return;
      }
      const list = data.matches || [];
      if (list.length === 0) {
        body.innerHTML = '<div class="sf-empty">当前暂无进行中的公开对局，快去开一桌吧！</div>';
        return;
      }
      body.innerHTML = list.map(m => {
        const names = (m.players || []).map(p => (p.isBot ? '🤖' : '') + escapeHtml(p.name)).join(' vs ');
        return `
          <div class="sf-row">
            <span class="sf-dot online"></span>
            <div class="sf-info">
              <div class="sf-name">${escapeHtml(m.gameLabel)} · ${m.roomId}号房</div>
              <div class="sf-sub">${names} · 👁 ${m.spectatorCount} 人观战</div>
            </div>
            <div class="sf-actions">
              <button type="button" class="sf-btn" data-sft-go="${escapeHtml(m.game)}:${m.roomId}">👁️ 观战</button>
            </div>
          </div>`;
      }).join('');
      body.querySelectorAll('[data-sft-go]').forEach(btn => {
        btn.addEventListener('click', () => {
          const [g, rid] = btn.dataset.sftGo.split(':');
          enterSpectateRoom(g, Number(rid));
        });
      });
    } catch (_) {
      body.innerHTML = '<div class="sf-empty">网络异常，请稍后重试</div>';
    }
  }

  function isSpectatePage() {
    try { return new URLSearchParams(location.search).get('spectate') === '1'; } catch (_) { return false; }
  }

  function mountSpectateBanner(game, roomId, count) {
    ensureFriendsStyles();
    let bar = document.getElementById('siteSpectateBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'siteSpectateBar';
      bar.className = 'site-invite-toast';
      bar.style.top = '8px';
      bar.style.width = 'auto';
      bar.style.maxWidth = '92vw';
      bar.innerHTML = `
        <span id="siteSpectateBarText">👁️ 观战模式（只读）· 房 #${Number(roomId)} · ${Number(count) || 0} 人观战</span>
        <button type="button" class="sf-btn" id="siteSpectateExitBtn">退出观战</button>
      `;
      document.body.appendChild(bar);
      bar.querySelector('#siteSpectateExitBtn').addEventListener('click', () => {
        authFetch('/api/roomAccess', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ game, target: 'home' })
        }).then(r => r.json()).then(d => {
          location.href = (d && d.ok && d.token) ? `/${game}/index.html?t=${encodeURIComponent(d.token)}` : '/login.html';
        }).catch(() => { location.href = '/login.html'; });
      });
    } else {
      updateSpectateCount(count, roomId);
    }
  }

  function updateSpectateCount(count, roomId) {
    const el = document.getElementById('siteSpectateBarText');
    if (!el) return;
    const rid = roomId || new URLSearchParams(location.search).get('roomId') || '';
    el.textContent = `👁️ 观战模式（只读）· 房 #${rid} · ${Number(count) || 0} 人观战`;
  }

  window.enterSpectateRoom = enterSpectateRoom;
  window.openSpectateFeaturedModal = openSpectateFeaturedModal;
  window.isSpectatePage = isSpectatePage;
  window.mountSpectateBanner = mountSpectateBanner;
  window.updateSpectateCount = updateSpectateCount;

  // ===================== 玩家头像预设与名片（UX-3） =====================
  const AVATAR_PRESETS = [
    { key: 'rat', icon: '🐭', label: '子鼠', bg: '#475569' },
    { key: 'ox', icon: '🐮', label: '丑牛', bg: '#78350f' },
    { key: 'tiger', icon: '🐯', label: '寅虎', bg: '#b45309' },
    { key: 'rabbit', icon: '🐰', label: '卯兔', bg: '#be185d' },
    { key: 'dragon', icon: '🐲', label: '辰龙', bg: '#b91c1c' },
    { key: 'snake', icon: '🐍', label: '巳蛇', bg: '#047857' },
    { key: 'horse', icon: '🐴', label: '午马', bg: '#9a3412' },
    { key: 'goat', icon: '🐐', label: '未羊', bg: '#4338ca' },
    { key: 'monkey', icon: '🐵', label: '申猴', bg: '#92400e' },
    { key: 'rooster', icon: '🐔', label: '酉鸡', bg: '#c2410c' },
    { key: 'dog', icon: '🐶', label: '戌狗', bg: '#854d0e' },
    { key: 'pig', icon: '🐷', label: '亥猪', bg: '#db2777' },
    { key: 'spade_a', icon: '♠A', label: '黑桃A', bg: '#1e293b' },
    { key: 'heart_k', icon: '♥K', label: '红桃K', bg: '#991b1b' },
    { key: 'diamond_q', icon: '♦Q', label: '方块Q', bg: '#b91c1c' },
    { key: 'club_j', icon: '♣J', label: '梅花J', bg: '#0f172a' },
    { key: 'big_joker', icon: '王', label: '大王', bg: '#7c2d12' },
    { key: 'small_joker', icon: '鬼', label: '小王', bg: '#3730a3' },
    { key: 'spade_k', icon: '♠K', label: '黑桃K', bg: '#334155' },
    { key: 'heart_a', icon: '♥A', label: '红桃A', bg: '#be123c' }
  ];
  const AVATAR_MAP = new Map(AVATAR_PRESETS.map(a => [a.key, a]));

  function getDefaultAvatarKey(username) {
    const s = String(username || '');
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return AVATAR_PRESETS[h % 12].key;
  }

  function resolveAvatarPreset(key, username) {
    const k = String(key || '').trim().toLowerCase();
    return AVATAR_MAP.get(k) || AVATAR_MAP.get(getDefaultAvatarKey(username)) || AVATAR_PRESETS[0];
  }

  function ensureAvatarAndAchStyles() {
    if (document.getElementById('siteAvatarAchStyle')) return;
    const style = document.createElement('style');
    style.id = 'siteAvatarAchStyle';
    style.textContent = `
      .site-avatar {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 50%;
        color: #ffffff;
        font-weight: 800;
        flex-shrink: 0;
        vertical-align: middle;
        line-height: 1;
        border: 1.5px solid rgba(255, 255, 255, 0.28);
        user-select: none;
      }
      .site-avatar.is-vip {
        border: 2px solid #f5d36e;
        box-shadow: 0 0 8px rgba(245, 211, 110, 0.65);
      }
      .sa-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 8px;
        padding: 4px 0;
      }
      .sa-item {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        padding: 8px 4px;
        border-radius: 10px;
        border: 1px solid var(--panel-field-border, rgba(128, 128, 128, 0.24));
        background: var(--panel-field-bg, rgba(128, 128, 128, 0.08));
        color: var(--panel-text, inherit);
        cursor: pointer;
        font-size: 11px;
      }
      .sa-item.selected {
        border-color: var(--panel-border, #f5d36e);
        background: var(--panel-btn-bg, rgba(207, 169, 78, 0.22));
      }
      .ach-progress-bar {
        height: 8px;
        border-radius: 999px;
        background: var(--panel-field-bg, rgba(128, 128, 128, 0.2));
        overflow: hidden;
        margin: 6px 0 12px;
      }
      .ach-progress-fill {
        height: 100%;
        border-radius: 999px;
        background: linear-gradient(90deg, #eab308, #f59e0b);
        transition: width 0.3s ease;
      }
      .ach-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(195px, 1fr));
        gap: 8px;
      }
      .ach-card {
        display: flex;
        gap: 9px;
        align-items: center;
        padding: 9px 10px;
        border-radius: 10px;
        border: 1px solid var(--panel-field-border, rgba(128, 128, 128, 0.22));
        background: var(--panel-field-bg, rgba(128, 128, 128, 0.06));
        opacity: 0.62;
      }
      .ach-card.unlocked {
        opacity: 1;
        border-color: var(--panel-border, rgba(245, 211, 110, 0.65));
        background: var(--panel-btn-bg, rgba(207, 169, 78, 0.14));
      }
      .ach-icon { font-size: 22px; flex-shrink: 0; }
      .ach-meta { flex: 1; min-width: 0; }
      .ach-title { font-size: 13px; font-weight: 700; color: var(--panel-title, var(--panel-text, inherit)); }
      .ach-desc { font-size: 11px; color: var(--panel-dim, #94a3b8); margin-top: 2px; }
      .ach-bonus { font-size: 10.5px; color: var(--accent-strong, #eab308); margin-top: 2px; font-weight: 600; }
    `;
    document.head.appendChild(style);
  }

  function renderAvatarHtml(key, opts = {}) {
    ensureAvatarAndAchStyles();
    const p = resolveAvatarPreset(key, opts.username);
    const sz = Math.max(18, Math.min(64, Number(opts.size) || 28));
    const fs = Array.from(p.icon).length >= 2 ? Math.round(sz * 0.4) : Math.round(sz * 0.56);
    const vipCls = opts.vip ? ' is-vip' : '';
    return `<span class="site-avatar${vipCls}" style="width:${sz}px;height:${sz}px;font-size:${fs}px;background:${p.bg};" title="${escapeHtml(opts.username || p.label)}">${escapeHtml(p.icon)}</span>`;
  }

  function openAvatarPickerModal() {
    if (!getSiteToken()) return;
    ensureFriendsStyles();
    ensureAvatarAndAchStyles();
    let overlay = document.getElementById('siteAvatarOverlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'siteAvatarOverlay';
      overlay.className = 'site-friends-overlay';
      overlay.innerHTML = `
        <div class="site-friends-box" role="dialog" aria-label="选择个性头像">
          <div class="site-friends-head">
            <div class="site-friends-title">🎭 选择个性头像</div>
            <button type="button" class="site-friends-close" id="saCloseBtn">关闭</button>
          </div>
          <div class="site-friends-body" id="saBody"></div>
        </div>
      `;
      overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.classList.remove('show'); });
      document.body.appendChild(overlay);
      overlay.querySelector('#saCloseBtn').addEventListener('click', () => overlay.classList.remove('show'));
    }
    const u = getSiteUser() || {};
    const curKey = resolveAvatarPreset(u.avatar, u.username).key;
    const body = overlay.querySelector('#saBody');
    body.innerHTML = `<div class="sa-grid">${AVATAR_PRESETS.map(p => `
      <button type="button" class="sa-item ${p.key === curKey ? 'selected' : ''}" data-sa-key="${p.key}">
        ${renderAvatarHtml(p.key, { username: u.username, vip: u.vip, size: 38 })}
        <span>${escapeHtml(p.label)}</span>
      </button>`).join('')}</div>`;
    body.querySelectorAll('[data-sa-key]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const key = btn.dataset.saKey;
        try {
          const res = await authFetch('/api/user/avatar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ avatar: key })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.ok) {
            notifySafe(data.message || '保存头像失败', 'error');
            return;
          }
          const cur = getSiteUser();
          if (cur) { cur.avatar = key; setSiteUser(cur); }
          overlay.classList.remove('show');
          notifySafe('头像已更新！', 'success', 1800);
          const pickerWelcome = document.getElementById('pickerWelcome');
          if (pickerWelcome && cur) {
            const vipTag = cur.vip ? ' · 👑VIP' : '';
            pickerWelcome.innerHTML = `${renderAvatarHtml(cur.avatar, { username: cur.username, vip: cur.vip, size: 24 })} 欢迎，${escapeHtml(cur.username)}${vipTag} ${renderRankBadge(cur.rank || cur.score || 0)} · 积分 ${Number(cur.score) || 0}`;
          }
        } catch (_) {}
      });
    });
    overlay.classList.add('show');
  }

  // ===================== 成就徽章弹窗（NF-3） =====================
  let _achCat = 'all';
  async function openAchievementsModal() {
    if (!getSiteToken()) return;
    ensureFriendsStyles();
    ensureAvatarAndAchStyles();
    let overlay = document.getElementById('siteAchOverlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'siteAchOverlay';
      overlay.className = 'site-friends-overlay';
      overlay.innerHTML = `
        <div class="site-friends-box" style="width:min(560px,95vw);" role="dialog" aria-label="成就徽章">
          <div class="site-friends-head">
            <div class="site-friends-title">🏅 成就徽章</div>
            <button type="button" class="site-friends-close" id="achCloseBtn">关闭</button>
          </div>
          <div class="site-friends-tabs">
            <button type="button" class="site-friends-tab" data-ach-cat="all">全部</button>
            <button type="button" class="site-friends-tab" data-ach-cat="milestone">里程碑</button>
            <button type="button" class="site-friends-tab" data-ach-cat="huolong">攉龙</button>
            <button type="button" class="site-friends-tab" data-ach-cat="board">棋类</button>
            <button type="button" class="site-friends-tab" data-ach-cat="social">社交</button>
          </div>
          <div class="site-friends-body" id="achBody"></div>
        </div>
      `;
      overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.classList.remove('show'); });
      document.body.appendChild(overlay);
      overlay.querySelector('#achCloseBtn').addEventListener('click', () => overlay.classList.remove('show'));
    }
    overlay.classList.add('show');
    const body = overlay.querySelector('#achBody');
    body.innerHTML = '<div class="sf-empty">正在加载成就…</div>';
    try {
      const res = await authFetch('/api/achievements');
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        body.innerHTML = `<div class="sf-empty">${escapeHtml(data.message || '加载失败')}</div>`;
        return;
      }
      const renderCat = () => {
        overlay.querySelectorAll('[data-ach-cat]').forEach(b => b.classList.toggle('active', b.dataset.achCat === _achCat));
        const pct = data.total > 0 ? Math.round((data.unlockedCount / data.total) * 100) : 0;
        const filtered = _achCat === 'all' ? data.items : data.items.filter(a => a.cat === _achCat);
        body.innerHTML = `
          <div style="font-size:12px;color:var(--panel-dim,#94a3b8);display:flex;justify-content:space-between;">
            <span>已解锁 <strong>${data.unlockedCount}</strong> / ${data.total} 枚</span>
            <span>${pct}%</span>
          </div>
          <div class="ach-progress-bar"><div class="ach-progress-fill" style="width:${pct}%;"></div></div>
          <div class="ach-grid">${filtered.map(a => `
            <div class="ach-card ${a.unlocked ? 'unlocked' : ''}">
              <span class="ach-icon">${escapeHtml(a.icon)}</span>
              <div class="ach-meta">
                <div class="ach-title">${escapeHtml(a.title)}${a.unlocked ? ' ✅' : ''}</div>
                <div class="ach-desc">${escapeHtml(a.desc)}</div>
                <div class="ach-bonus">奖励 +${Number(a.bonus) || 0} 积分</div>
              </div>
            </div>`).join('')}</div>
        `;
      };
      overlay.querySelectorAll('[data-ach-cat]').forEach(b => {
        b.onclick = () => { _achCat = b.dataset.achCat; renderCat(); };
      });
      renderCat();
    } catch (_) {
      body.innerHTML = '<div class="sf-empty">网络异常，请稍后重试</div>';
    }
  }

  function injectAvatarAndAchButtons() {
    if (!getSiteToken()) return;
    
    // 优先尝试注入到 lobby 个人组容器
    var personalSlot = document.getElementById('lobbySlotPersonal');
    if (personalSlot) {
      ensureFriendsStyles();
      if (!document.getElementById('siteAchBtn')) {
        var achBtn = document.createElement('button');
        achBtn.type = 'button';
        achBtn.id = 'siteAchBtn';
        achBtn.className = 'btn-rules lobby-item-btn';
        achBtn.textContent = '🏅 成就';
        achBtn.addEventListener('click', function() { openAchievementsModal(); closeLobbyMorePanelIfDefined(); });
        personalSlot.appendChild(achBtn);
      }
      if (!document.getElementById('siteAvatarBtn')) {
        var avatarBtn = document.createElement('button');
        avatarBtn.type = 'button';
        avatarBtn.id = 'siteAvatarBtn';
        avatarBtn.className = 'btn-rules lobby-item-btn';
        avatarBtn.textContent = '🎭 头像';
        avatarBtn.addEventListener('click', function() { openAvatarPickerModal(); closeLobbyMorePanelIfDefined(); });
        personalSlot.appendChild(avatarBtn);
      }
      return;
    }
    
    // 回退：原有逻辑
    var anchor = document.getElementById('siteFeaturedBtn') || document.getElementById('siteFriendsBtn') || document.getElementById('dailyCheckinBtn');
    if (!anchor || !anchor.parentNode) return;
    var baseCls = anchor.className.replace(/\bfriends-entry-btn\b/g, '').replace(/\bcheckin-entry-btn\b/g, '').replace(/\bhas-red-dot\b/g, '').trim();
    if (!document.getElementById('siteAchBtn')) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'siteAchBtn';
      btn.className = baseCls;
      btn.textContent = '🏅 成就';
      btn.addEventListener('click', openAchievementsModal);
      anchor.after(btn);
    }
    if (!document.getElementById('siteAvatarBtn')) {
      var achBtn2 = document.getElementById('siteAchBtn') || anchor;
      var btn2 = document.createElement('button');
      btn2.type = 'button';
      btn2.id = 'siteAvatarBtn';
      btn2.className = baseCls;
      btn2.textContent = '🎭 头像';
      btn2.addEventListener('click', openAvatarPickerModal);
      achBtn2.after(btn2);
    }
  }

  window.AVATAR_PRESETS = AVATAR_PRESETS;
  window.renderAvatarHtml = renderAvatarHtml;
  window.openAvatarPickerModal = openAvatarPickerModal;
  window.openAchievementsModal = openAchievementsModal;

  // Esc 键统一关闭全局弹窗
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    ['siteThemeOverlay', 'siteRulesOverlay', 'siteAdminOverlay', 'siteCheckinOverlay', 'siteStatsOverlay', 'siteFriendsOverlay', 'siteFeaturedOverlay', 'siteAvatarOverlay', 'siteAchOverlay'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.remove('show');
    });
  });

  // 页面加载时自动同步主题、管理后台入口、全站公告横幅与每日签到红点
  window.addEventListener('DOMContentLoaded', () => {
    applySiteTheme();
    syncAdminEntryButtons();
    if (isAnnouncementPage()) {
      initSiteAnnouncement();
    }
    if (getSiteToken()) {
      refreshCheckinBadge();
      injectFriendsEntryButton();
      injectFeaturedSpectateButton();
      injectAvatarAndAchButtons();
      refreshFriendsData();
      authFetch('/api/profile')
        .then(r => r.json())
        .then(data => {
          if (data && data.ok && data.user) {
            setSiteUser(data.user);
            applySiteTheme(data.user.theme);
            syncAdminEntryButtons(data.user.role === 'superadmin' || data.user.role === 'admin' || data.user.isAdmin === true);
          }
        })
        .catch(() => {});
    }
  });
})();
