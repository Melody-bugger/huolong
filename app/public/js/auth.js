// 站点统一登录

function switchTab(tab) {
  document.getElementById('loginForm').style.display = tab === 'login' ? '' : 'none';
  document.getElementById('registerForm').style.display = tab === 'register' ? '' : 'none';
  document.getElementById('tabLogin').classList.toggle('active', tab === 'login');
  document.getElementById('tabRegister').classList.toggle('active', tab === 'register');
}

function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('show');
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('show');
}

window.openModal = openModal;
window.closeModal = closeModal;

function openGamePicker(user) {
  if (typeof showGamePicker === 'function') showGamePicker(user);
  refreshLobbySummary();
}

async function refreshLobbySummary() {
  const cards = Array.from(document.querySelectorAll('.picker-card[data-game]'));
  if (!cards.length) return;
  let summary = null;
  try {
    const fetchFn = typeof authFetch === 'function' ? authFetch : fetch;
    const res = await fetchFn('/api/lobby/summary');
    if (!res || !res.ok) return;
    const data = await res.json();
    if (data && data.ok && data.summary && typeof data.summary === 'object') summary = data.summary;
  } catch (_) {
    return;
  }
  if (!summary) return;
  cards.forEach((card) => {
    const game = card.getAttribute('data-game');
    const badge = card.querySelector('.picker-live-badge');
    if (!badge || badge.getAttribute('data-live-game') !== game) return;
    const s = summary[game] && typeof summary[game] === 'object' ? summary[game] : {};
    const waiting = Math.max(0, Number(s.waitingRooms) || 0);
    const playing = Math.max(0, Number(s.playingRooms) || 0);
    const online = Math.max(0, Number(s.onlinePlayers) || 0);
    let text = '';
    if (waiting > 0) text = `${waiting} 桌待开`;
    else if (playing > 0) text = `${playing} 桌对弈中`;
    else if (online > 0) text = `${online} 人在线`;
    badge.textContent = text;
    if (text) badge.classList.remove('hidden');
    else badge.classList.add('hidden');
  });
}

function prefillFromLogin(...ids) {
  const u = document.getElementById('loginUsername');
  const val = u && u.value.trim();
  if (!val) return;
  ids.forEach((id) => {
    const el = document.getElementById(id);
    if (el && !el.value.trim()) el.value = val;
  });
}

window.addEventListener('DOMContentLoaded', () => {
  if (typeof applySiteTheme === 'function') applySiteTheme();
  // 捕获好友邀请链接参数 ?invite=huolong:123456
  try {
    const inv = new URLSearchParams(location.search).get('invite');
    if (inv && /^(huolong|gomoku|xiangqi|go):\d+$/.test(inv.trim())) {
      sessionStorage.setItem('pending_invite', inv.trim());
    }
  } catch (_) {}

  document.getElementById('tabLogin').addEventListener('click', () => switchTab('login'));
  document.getElementById('tabRegister').addEventListener('click', () => switchTab('register'));
  document.getElementById('loginForm').addEventListener('submit', onLogin);
  document.getElementById('registerForm').addEventListener('submit', onRegister);

  document.getElementById('btnResetSession').addEventListener('click', () => {
    prefillFromLogin('resetUsername');
    openModal('resetModal');
  });
  document.getElementById('btnForgotPassword').addEventListener('click', () => {
    prefillFromLogin('forgotUsername');
    openModal('forgotModal');
  });
  document.getElementById('btnUpdateUser').addEventListener('click', () => {
    prefillFromLogin('updateUsername');
    openModal('updateModal');
  });

  const user = getSiteUser();
  if (user && user.username && !getSiteToken()) {
    clearSiteUser();
  } else if (user && user.username && !location.search.includes('blockAutoHome')) {
    authFetch('/api/profile')
        .then(r => r.json().catch(() => ({})))
        .then(data => {
          if (data.ok && data.user) {
            setSiteUser(data.user);
            if (typeof applySiteTheme === 'function') applySiteTheme(data.user.theme);
            tryJoinPendingInvite().then((joined) => {
              if (!joined) openGamePicker(data.user);
            });
          } else {
            clearSiteUser();
          }
        })
        .catch(() => clearSiteUser());
  }
});

async function onLogin(e) {
  e.preventDefault();
  const username = document.getElementById('loginUsername').value.trim();
  const password = document.getElementById('loginPassword').value;
  if (!username || !password) return showNotification('请输入用户名和密码', 'error');

  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (!data.ok) return showNotification(data.message || '登录失败', 'error');

    setSiteUser(data.user);
    if (typeof applySiteTheme === 'function') applySiteTheme(data.user && data.user.theme);
    if (data.token) setSiteToken(data.token);
    showNotification('登录成功', 'success');

    try {
      const reconnected = await tryReconnectAfterLogin(data.user.username);
      if (reconnected) return;
      const joinedInvite = await tryJoinPendingInvite();
      if (joinedInvite) return;
    } catch (e) {
      showNotification(e.message || '重连房间失败，请从大厅手动进入', 'error', 4000);
    }

    // 手机上延迟显示游戏选择器，避免被提示遮挡
    setTimeout(() => openGamePicker(data.user), 300);
  } catch (_) {
    showNotification('网络错误', 'error');
  }
}

async function tryJoinPendingInvite() {
  const raw = sessionStorage.getItem('pending_invite');
  if (!raw) return false;
  sessionStorage.removeItem('pending_invite');
  const [game, ridStr] = raw.split(':');
  const roomId = parseInt(ridStr, 10);
  if (!game || !Number.isFinite(roomId)) return false;

  if (game === 'huolong' && roomId >= 100000 && roomId <= 999999) {
    let res = await authFetch('/api/huolong/rooms/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId, password: '' })
    });
    let data = await res.json().catch(() => ({}));
    if (res.status === 403) {
      const pwd = prompt(`房间 #${roomId} 需要密码，请输入房间密码：`) || '';
      if (!pwd) return false;
      res = await authFetch('/api/huolong/rooms/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId, password: pwd })
      });
      data = await res.json().catch(() => ({}));
    }
    if (res.ok && data.ok && data.token) {
      sessionStorage.setItem('hl_room_id', roomId);
      location.href = `/huolong/room.html?roomId=${roomId}&t=${encodeURIComponent(data.token)}`;
      return true;
    }
    showNotification(data.message || '邀请房间已关闭或密码错误', 'error', 3500);
    return false;
  }

  await redirectToActiveRoom(game, roomId, 'room');
  return true;
}

async function onRegister(e) {
  e.preventDefault();
  const username = document.getElementById('regUsername').value.trim();
  const email = document.getElementById('regEmail').value.trim();
  const password = document.getElementById('regPassword').value;
  if (!username || !email || !password) return showNotification('请填写完整信息', 'error');
  if (password.length < 6) return showNotification('密码至少 6 位', 'error');

  try {
    const res = await fetch('/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, email, password })
    });
    const data = await res.json();
    if (!data.ok) return showNotification(data.message || '注册失败', 'error');
    showNotification('注册成功，请登录', 'success');
    switchTab('login');
  } catch (_) {
    showNotification('网络错误', 'error');
  }
}

async function submitResetSession() {
  const username = document.getElementById('resetUsername').value.trim();
  const password = document.getElementById('resetPassword').value;
  if (!username || !password) return showNotification('请输入用户名和密码', 'error');

  try {
    const res = await fetch('/api/resetSession', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (!data.ok) return showNotification(data.message || '重置失败', 'error');
    closeModal('resetModal');
    showNotification(data.message || '已重置登录状态', 'success');
  } catch (_) {
    showNotification('网络错误', 'error');
  }
}

async function lookupForgotEmail() {
  const username = document.getElementById('forgotUsername').value.trim();
  if (!username) return showNotification('请输入用户名', 'error');

  try {
    const res = await fetch('/api/forgotPasswordLookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username })
    });
    const data = await res.json();
    if (!data.ok) return showNotification(data.message || '查询失败', 'error');
    const hint = document.getElementById('forgotHint');
    if (hint) hint.textContent = `注册邮箱提示：${data.maskedEmail}，请填写完整邮箱后重置密码。`;
    showNotification('已查询到邮箱提示', 'info');
  } catch (_) {
    showNotification('网络错误', 'error');
  }
}

async function submitForgotPassword() {
  const username = document.getElementById('forgotUsername').value.trim();
  const email = document.getElementById('forgotEmail').value.trim();
  const password = document.getElementById('forgotNewPassword').value;
  if (!username || !email || !password) return showNotification('请填写完整信息', 'error');
  if (password.length < 6) return showNotification('新密码至少 6 位', 'error');

  try {
    const res = await fetch('/api/resetPassword', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, email, password })
    });
    const data = await res.json();
    if (!data.ok) return showNotification(data.message || '重置失败', 'error');
    closeModal('forgotModal');
    showNotification(data.message || '密码已重置', 'success');
  } catch (_) {
    showNotification('网络错误', 'error');
  }
}

async function submitUpdateUser() {
  const username = document.getElementById('updateUsername').value.trim();
  const oldPassword = document.getElementById('updateOldPassword').value;
  const email = document.getElementById('updateEmail').value.trim();
  const password = document.getElementById('updateNewPassword').value;
  if (!username || !oldPassword) return showNotification('请输入用户名和原密码', 'error');
  if (!email && !password) return showNotification('请填写新邮箱或新密码', 'error');
  if (password && password.length < 6) return showNotification('新密码至少 6 位', 'error');

  try {
    const res = await fetch('/api/updateUserByPassword', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, oldPassword, email: email || undefined, password: password || undefined })
    });
    const data = await res.json();
    if (!data.ok) return showNotification(data.message || '修改失败', 'error');
    closeModal('updateModal');
    showNotification(data.message || '资料已更新', 'success');
  } catch (_) {
    showNotification('网络错误', 'error');
  }
}

window.submitResetSession = submitResetSession;
window.lookupForgotEmail = lookupForgotEmail;
window.submitForgotPassword = submitForgotPassword;
window.submitUpdateUser = submitUpdateUser;
