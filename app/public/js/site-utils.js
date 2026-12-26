const SITE_TOKEN_KEY = 'site_token';
const SITE_TOKEN_PERSIST_KEY = 'site_token_persist';
const SITE_USER_PERSIST_KEY = 'site_user_persist';

// 浏览器地址栏、软键盘与旋转均可能改变实际可见高度。
function syncAppViewportHeight() {
  const height = Math.floor(window.visualViewport ? window.visualViewport.height : window.innerHeight);
  if (height > 0) document.documentElement.style.setProperty('--app-dvh', `${height}px`);
}
syncAppViewportHeight();
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncAppViewportHeight, { passive: true });
  window.visualViewport.addEventListener('scroll', syncAppViewportHeight, { passive: true });
}
window.addEventListener('resize', syncAppViewportHeight, { passive: true });
window.addEventListener('orientationchange', syncAppViewportHeight, { passive: true });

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

