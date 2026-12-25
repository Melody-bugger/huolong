/**
 * 全站统计/签到/管理后台/主题/规则/好友/观战/成就等弹窗逻辑（Stage 93 从 site-utils.js 原样搬移至 site-utils-extra.js）
 * 需在 site-utils.js 之前引入；运行时引用 site-utils.js 的全局工具函数。
 */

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

