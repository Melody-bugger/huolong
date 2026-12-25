/**
 * 全站好友/约战/观战/头像/成就弹窗逻辑（Stage 94 从 site-utils-extra.js 原样搬移）
 * 需在 site-utils.js 与 site-utils-extra.js 之后或之前引入；运行时引用 site-utils.js 的全局工具函数。
 */
(function initSocialModals() {
  const GAME_LABELS = { huolong: '攉龙', gomoku: '五子棋', xiangqi: '中国象棋', go: '围棋' };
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

  window.addEventListener('DOMContentLoaded', () => {
    if (getSiteToken()) {
      injectFriendsEntryButton();
      injectFeaturedSpectateButton();
      injectAvatarAndAchButtons();
      refreshFriendsData();
    }
  });
})();
