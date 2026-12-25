/**
 * 全站公告横幅、每日 7 日签到、4 套主题切换弹窗与棋类规则弹窗（Stage 98 从 site-utils-extra.js 拆分）
 * 需在 site-utils.js 之后加载；暴露 window.initSiteAnnouncement / openCheckinModal / refreshCheckinBadge / openThemeModal / openBoardRulesModal。
 */
(function initSiteShopAndUiModals() {
  'use strict';
  const GAME_LABELS = { huolong: '攉龙', gomoku: '五子棋', xiangqi: '中国象棋', go: '围棋' };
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
    if (typeof window._ensureStatsModalDom === 'function') window._ensureStatsModalDom();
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
    if (typeof window._ensureStatsModalDom === 'function') window._ensureStatsModalDom();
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


  // ===================== 全站公共 4 套主题切换弹窗 =====================
  const SITE_THEME_OPTIONS = [
    { id: 'dark', name: '深色墨韵', desc: '深邃沉稳，夜间护眼不刺眼', swatch: 'linear-gradient(135deg,#0d1b2a,#1b3a4b)' },
    { id: 'light', name: '浅色雅白', desc: '清朗通透，日间高对比易读', swatch: 'linear-gradient(135deg,#f7f8fa,#e6ebf2)' },
    { id: 'eye', name: '青绿护眼', desc: '豆沙柔绿，长时间对弈更舒适', swatch: 'linear-gradient(135deg,#dbead8,#c7dfc4)' },
    { id: 'yellow', name: '暖纸淡黄', desc: '宣纸米黄，温润复古棋牌感', swatch: 'linear-gradient(135deg,#f6ecd2,#ead9b0)' }
  ];

  function ensureThemeModalDom() {
    if (typeof window._ensureStatsModalDom === 'function') window._ensureStatsModalDom();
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
    if (typeof window._ensureStatsModalDom === 'function') window._ensureStatsModalDom();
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


  window.addEventListener('DOMContentLoaded', () => {
    if (isAnnouncementPage()) initSiteAnnouncement();
    if (typeof getSiteToken === 'function' && getSiteToken()) refreshCheckinBadge();
  });
})();
