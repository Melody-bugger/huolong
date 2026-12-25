// ===================== 工具函数 =====================

// 获取或创建玩家唯一ID（用 sessionStorage，每个标签页独立身份）
function getPlayerId() {
  let id = sessionStorage.getItem('hl_player_id');
  if (!id) {
    id = 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    sessionStorage.setItem('hl_player_id', id);
  }
  return id;
}

// 获取/设置玩家名字（与当前标签页登录账号绑定）
function getPlayerName() {
  try {
    const raw = sessionStorage.getItem('site_user');
    if (raw) {
      const info = JSON.parse(raw);
      if (info && info.username) return String(info.username);
    }
  } catch (_) {}
  // 兼容：如果还没有登录信息，退回到本标签页的 hl_name
  return sessionStorage.getItem('hl_name') || '';
}

function setPlayerName(name) {
  // 只在本标签页记录一个备用昵称，不再写入 localStorage，避免多标签/多账号互相影响
  sessionStorage.setItem('hl_name', String(name || '').trim());
}

// 通知提示
let notifTimer = null;
function showNotification(msg, type = 'info', duration = 3000) {
  const el = document.getElementById('notification');
  if (!el) return;
  el.textContent = msg;
  el.className = `notification ${type}`;
  if (notifTimer) clearTimeout(notifTimer);
  notifTimer = setTimeout(() => { el.className = 'notification hidden'; }, duration);
}

// 领出牌型校验（与服务端 rules.js 同口径）：仅允许单张、单对、单三张，禁止拖拉机与甩牌
const LEAD_PATTERN_ERROR = '仅允许出单张、单对或单三张，禁止拖拉机和甩牌';
function validateLeadSelection(cards) {
  if (!Array.isArray(cards) || cards.length < 1 || cards.length > 3) return LEAD_PATTERN_ERROR;
  const first = cards[0];
  if (!first) return LEAD_PATTERN_ERROR;
  if (!cards.every(c => c && c.suit === first.suit && c.value === first.value)) return LEAD_PATTERN_ERROR;
  return '';
}

// ===================== 主题（背景设置） =====================

function normalizeThemeMode(mode) {
  const m = String(mode || '').trim().toLowerCase();
  if (m === 'light' || m === 'dark' || m === 'eye' || m === 'yellow') return m;
  return 'dark';
}

function getUserThemeMode() {
  try {
    const raw = sessionStorage.getItem('site_user');
    const info = raw ? JSON.parse(raw) : null;
    return normalizeThemeMode(info && info.theme);
  } catch (_) {
    return 'dark';
  }
}

function applyThemeMode(mode) {
  const m = normalizeThemeMode(mode);
  if (typeof applySiteTheme === 'function') {
    return applySiteTheme(m);
  }
  try {
    document.documentElement.setAttribute('data-theme', m);
    if (document.body) document.body.setAttribute('data-theme', m);
  } catch (_) {}
  return m;
}

function applyThemeFromUser() {
  return applyThemeMode(getUserThemeMode());
}

// ===================== 卡牌风格 =====================
// classic: 现有“纯 CSS 绘制”风格
// dora: 使用 dora/ 目录下图片进行渲染（简笔猫）
// dogs: 使用 pokers/dogs 目录下图片进行渲染（可爱小狗）
// dora2: 使用 pokers/dora2 目录下图片进行渲染（可爱小猫）
function normalizeCardStyleMode(mode) {
  const m = String(mode || '').trim().toLowerCase();
  if (m === 'dora' || m === 'classic' || m === 'dogs' || m === 'dora2') return m;
  return 'classic';
}

function getUserCardStyleMode() {
  try {
    const raw = sessionStorage.getItem('site_user');
    const info = raw ? JSON.parse(raw) : null;
    if (info && info.cardStyle) return normalizeCardStyleMode(info.cardStyle);
  } catch (_) {}
  try {
    const legacy = localStorage.getItem('hl_card_style');
    if (legacy) return normalizeCardStyleMode(legacy);
  } catch (_) {}
  return 'classic';
}

/** 记牌器是否对当前登录用户开放（仅 VIP 账号开放） */
function getCardCounterEnabledFromSession() {
  try {
    const raw = sessionStorage.getItem('site_user');
    const info = raw ? JSON.parse(raw) : null;
    return !!(info && info.vip === true);
  } catch (_) {
    return false;
  }
}

/** 从服务端拉取最新用户资料（积分/主题/卡牌风格）并写入 sessionStorage */
async function syncUserProfileFromServer(username) {
  const uname = String(username || '').trim();
  if (!uname) return null;
  try {
    const fetchFn = typeof authFetch === 'function' ? authFetch : fetch;
    const opts = typeof authFetch === 'function'
      ? {}
      : { credentials: 'include' };
    const res = await fetchFn(`/api/profile?username=${encodeURIComponent(uname)}`, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data || !data.ok || !data.user) return null;
    const u = data.user;
    try {
      const raw = sessionStorage.getItem('site_user');
      const info = raw ? JSON.parse(raw) : {};
      info.username = u.username || uname;
      if (u.email) info.email = u.email;
      if (typeof u.score === 'number') info.score = u.score;
      if (u.theme) info.theme = u.theme;
      if (u.cardStyle !== undefined && u.cardStyle !== null) {
        info.cardStyle = normalizeCardStyleMode(u.cardStyle);
      }
      if (u.dealWeight !== undefined && u.dealWeight !== null) {
        info.dealWeight = Number(u.dealWeight) || 1;
      }
      info.vip = u.vip === true;
      sessionStorage.setItem('site_user', JSON.stringify(info));
    } catch (_) {}
    try { applyThemeFromUser(); } catch (_) {}
    try { applyCardStyleFromUser(); } catch (_) {}
    return u;
  } catch (_) {
    return null;
  }
}

function applyCardStyleMode(mode) {
  const m = normalizeCardStyleMode(mode);
  try {
    window.__hlCardStyle = m;
    document.documentElement.setAttribute('data-card-style', m);
    if (document.body) document.body.setAttribute('data-card-style', m);
  } catch (_) {}
  return m;
}

function applyCardStyleFromUser() {
  return applyCardStyleMode(getUserCardStyleMode());
}

function getCurrentCardStyleMode() {
  return normalizeCardStyleMode(window.__hlCardStyle || getUserCardStyleMode());
}

try {
  window.addEventListener('DOMContentLoaded', () => applyCardStyleFromUser());
} catch (_) {}

// 添加消息到日志（游戏页）
function addMessage(name, text) {
  const log = document.getElementById('messageLog');
  if (!log) return;
  const item = document.createElement('div');
  item.className = 'message-item';
  item.innerHTML = `<span class="msg-name">${escHtml(name)}：</span>${escHtml(text)}`;
  log.appendChild(item);
  // 3秒后自动移除，避免遮挡
  setTimeout(() => {
    try { item.remove(); } catch (_) {}
  }, 3000);
  // 最多显示6条
  while (log.children.length > 6) log.removeChild(log.firstChild);
}

function escHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 页面加载时自动应用主题（如已登录）
try {
  window.addEventListener('DOMContentLoaded', () => applyThemeFromUser());
} catch (_) {}

// ===================== Bug反馈（仅大厅 index.html，登录后可用） =====================

let __hlFeedbackInited = false;

function isLobbyPageForFeedback() {
  try {
    const p = (location.pathname || '').toLowerCase().replace(/\\/g, '/');
    const seg = (p.split('/').pop() || '').split('?')[0];
    if (seg === 'login.html') return false;
    return seg === 'index.html' || p === '/' || p === '';
  } catch (_) {
    return false;
  }
}

function initFeedbackWidget() {
  if (__hlFeedbackInited) return;
  // 仅游戏大厅展示，房间/游戏/登录等页面不挂载
  if (!isLobbyPageForFeedback()) return;
  __hlFeedbackInited = true;

  try {
    const raw = sessionStorage.getItem('site_user');
    if (!raw) return;
    const info = JSON.parse(raw);
    if (!info || !info.username) return;
  } catch (_) {
    return;
  }

  // 浮动按钮
  const btn = document.createElement('button');
  btn.id = 'hlFeedbackBtn';
  btn.textContent = 'Bug反馈';
  btn.style.cssText = [
    'position:fixed',
    'right:12px',
    'bottom:12px',
    'z-index:9999',
    'padding:8px 12px',
    'border:1px solid var(--panel-btn-border)',
    'background:var(--panel-btn-bg)',
    'color:var(--panel-title)',
    'border-radius:8px',
    'cursor:pointer',
    'font-size:13px'
  ].join(';');
  btn.addEventListener('click', () => openFeedbackModal());
  document.body.appendChild(btn);

  // 弹窗容器
  const overlay = document.createElement('div');
  overlay.id = 'hlFeedbackOverlay';
  overlay.style.cssText = [
    'position:fixed',
    'inset:0',
    'background:var(--panel-overlay)',
    'display:none',
    'align-items:center',
    'justify-content:center',
    'z-index:10000',
    'padding:14px'
  ].join(';');
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeFeedbackModal(); });

  overlay.innerHTML = `
    <div style="
      width:min(640px, 94vw);
      max-height:86vh;
      overflow:hidden;
      background:var(--panel-bg);
      border:1px solid var(--panel-border);
      border-radius:12px;
      box-shadow:0 18px 50px var(--panel-shadow);
      display:flex;
      flex-direction:column;
    ">
      <div style="
        padding:12px 14px;
        border-bottom:1px solid var(--panel-divider);
        display:flex;
        align-items:center;
        justify-content:space-between;
        color:var(--panel-title);
        font-weight:bold;
        letter-spacing:2px;
        font-size:14px;
      ">
        <span>Bug反馈</span>
        <button id="hlFeedbackClose" style="
          padding:6px 12px;
          border:1px solid var(--panel-btn-border);
          background:var(--panel-btn-bg);
          color:var(--panel-title);
          border-radius:8px;
          cursor:pointer;
          font-size:12px;
        ">关闭</button>
      </div>
      <div style="padding:12px 14px 14px; overflow:auto;">
        <div style="color:var(--panel-text); font-size:12px; margin-bottom:8px;">
          请描述问题（可上传截图，最多5张）。
        </div>
        <textarea id="hlFeedbackText" placeholder="请输入反馈内容..."
          style="
            width:100%;
            min-height:120px;
            resize:vertical;
            padding:10px 12px;
            border-radius:10px;
            border:1px solid var(--panel-field-border);
            background:var(--panel-field-bg);
            color:var(--panel-text);
            outline:none;
            font-size:13px;
            line-height:1.5;
          "></textarea>

        <div style="display:flex; gap:10px; align-items:center; margin-top:10px; flex-wrap:wrap;">
          <input id="hlFeedbackFiles" type="file" accept="image/*" multiple
            style="color:var(--panel-text); font-size:12px;" />
          <button id="hlFeedbackSubmit" style="
            padding:8px 14px;
            border:1px solid var(--panel-btn-border);
            background:var(--panel-btn-bg);
            color:var(--panel-title);
            border-radius:10px;
            cursor:pointer;
            font-size:13px;
            font-weight:bold;
          ">提交</button>
          <span id="hlFeedbackStatus" style="color:var(--panel-dim); font-size:12px;"></span>
        </div>

        <div id="hlFeedbackPreview" style="display:flex; flex-wrap:wrap; gap:8px; margin-top:10px;"></div>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  overlay.querySelector('#hlFeedbackClose')?.addEventListener('click', closeFeedbackModal);
  overlay.querySelector('#hlFeedbackSubmit')?.addEventListener('click', submitFeedback);
  overlay.querySelector('#hlFeedbackFiles')?.addEventListener('change', renderFeedbackPreview);
}

function openFeedbackModal() {
  const overlay = document.getElementById('hlFeedbackOverlay');
  if (!overlay) return;
  overlay.style.display = 'flex';
  const st = overlay.querySelector('#hlFeedbackStatus');
  if (st) st.textContent = '';
  renderFeedbackPreview();
}

function closeFeedbackModal() {
  const overlay = document.getElementById('hlFeedbackOverlay');
  if (!overlay) return;
  overlay.style.display = 'none';
}

function renderFeedbackPreview() {
  const overlay = document.getElementById('hlFeedbackOverlay');
  if (!overlay) return;
  const input = overlay.querySelector('#hlFeedbackFiles');
  const preview = overlay.querySelector('#hlFeedbackPreview');
  if (!input || !preview) return;
  preview.innerHTML = '';
  const files = Array.from(input.files || []).slice(0, 5);
  files.forEach(f => {
    const box = document.createElement('div');
    box.style.cssText = 'width:72px;height:72px;border-radius:10px;overflow:hidden;border:1px solid var(--panel-field-border);background:var(--panel-field-bg);';
    const img = document.createElement('img');
    img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
    img.alt = f.name;
    box.appendChild(img);
    preview.appendChild(box);
    const reader = new FileReader();
    reader.onload = () => { img.src = String(reader.result || ''); };
    reader.readAsDataURL(f);
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => resolve('');
    reader.readAsDataURL(file);
  });
}

async function submitFeedback() {
  const overlay = document.getElementById('hlFeedbackOverlay');
  if (!overlay) return;
  const textEl = overlay.querySelector('#hlFeedbackText');
  const filesEl = overlay.querySelector('#hlFeedbackFiles');
  const statusEl = overlay.querySelector('#hlFeedbackStatus');
  const btn = overlay.querySelector('#hlFeedbackSubmit');
  const message = String(textEl?.value || '').trim();
  if (!message) {
    if (statusEl) statusEl.textContent = '请先填写反馈内容';
    return;
  }

  const files = Array.from(filesEl?.files || []).slice(0, 5);
  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = '正在提交...';

  const images = [];
  for (const f of files) {
    const dataUrl = await readFileAsDataUrl(f);
    if (dataUrl && dataUrl.startsWith('data:image/')) {
      images.push({ name: f.name, dataUrl });
    }
  }

  try {
    const fetchFn = typeof authFetch === 'function' ? authFetch : fetch;
    const res = await fetchFn('/api/huolong/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, images })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data || data.ok !== true) {
      throw new Error((data && data.message) || '提交失败');
    }
    if (statusEl) statusEl.textContent = '提交成功，感谢！';
    if (typeof showNotification === 'function') showNotification('反馈已提交，感谢！', 'success');
    if (textEl) textEl.value = '';
    if (filesEl) filesEl.value = '';
    renderFeedbackPreview();
    setTimeout(() => closeFeedbackModal(), 600);
  } catch (e) {
    if (statusEl) statusEl.textContent = e && e.message ? e.message : '提交失败';
    if (typeof showNotification === 'function') showNotification('反馈提交失败', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// 自动初始化（登录后页面）
try {
  window.addEventListener('DOMContentLoaded', () => initFeedbackWidget());
} catch (_) {}

// ===================== 牌面渲染 =====================

const SUIT_SYMBOL = { spade: '♠', heart: '♥', diamond: '♦', club: '♣' };
const SUIT_NAME   = { spade: '黑桃', heart: '红心', diamond: '方块', club: '梅花' };
const SUIT_IMG_PREFIX = { spade: 'Spade', heart: 'Heart', diamond: 'Diamond', club: 'Club' };
const CARD_BACK_MAP = {
  dora:  { cls: 'card-back dora-back',  src: '/huolong/dora/184x272/Back.webp' },
  dogs:  { cls: 'card-back dogs-back',  src: '/huolong/dogs/Card_Back.webp' },
  dora2: { cls: 'card-back dora2-back', src: '/huolong/dora2/Back.webp' }
};
const _preloadedCardStyles = new Set();

function getCdnAssetUrl(relPath) {
  let base = '';
  try {
    if (window.SITE_CDN_BASE) base = String(window.SITE_CDN_BASE);
    else if (typeof getSiteUser === 'function') {
      const u = getSiteUser();
      if (u && u.cdnBaseUrl) base = String(u.cdnBaseUrl);
    }
  } catch (_) {}
  base = base.replace(/\/+$/, '');
  return base ? `${base}${relPath}` : relPath;
}

function buildStyleCardImageSrc(card, basePath, smallJokerFile) {
  if (card.isJoker) {
    const file = card.jokerType === 'big' ? 'Joker_Big.webp' : smallJokerFile;
    return getCdnAssetUrl(`${basePath}/${file}`);
  }
  const suitPrefix = SUIT_IMG_PREFIX[card.suit];
  if (!suitPrefix) return '';
  return getCdnAssetUrl(`${basePath}/${suitPrefix}_${String(card.value)}.webp`);
}

function getDoraCardImageSrc(card)  { return buildStyleCardImageSrc(card, '/huolong/dora/184x272', 'Joker_Little.webp'); }
function getDogsCardImageSrc(card)  { return buildStyleCardImageSrc(card, '/huolong/dogs', 'Joker_Small.webp'); }
function getDora2CardImageSrc(card) { return buildStyleCardImageSrc(card, '/huolong/dora2', 'Joker_Small.webp'); }

const STYLE_CARD_SRC_GETTERS = {
  dora: getDoraCardImageSrc,
  dogs: getDogsCardImageSrc,
  dora2: getDora2CardImageSrc
};

/**
 * 闲时静默预加载指定图片牌面的全套 55 张资源（52 张普通牌 + 大小王 + 牌背）
 * @param {string} styleMode
 */
function preloadCardStyleAssets(styleMode) {
  const mode = normalizeCardStyleMode(styleMode);
  if (mode === 'classic') return;
  if (_preloadedCardStyles.has(mode)) return;

  const srcGetter = STYLE_CARD_SRC_GETTERS[mode];
  const backCfg = CARD_BACK_MAP[mode];
  if (!srcGetter || !backCfg) return;
  _preloadedCardStyles.add(mode);

  const suits = ['spade', 'heart', 'diamond', 'club'];
  const values = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  const urls = [];
  for (const suit of suits) {
    for (const value of values) {
      const u = srcGetter({ suit, value, isJoker: false });
      if (u) urls.push(u);
    }
  }
  urls.push(srcGetter({ isJoker: true, jokerType: 'big' }));
  urls.push(srcGetter({ isJoker: true, jokerType: 'small' }));
  urls.push(getCdnAssetUrl(backCfg.src));

  const queue = urls.filter(Boolean);
  const MAX_CONCURRENT = 4;
  let cursor = 0;
  let active = 0;
  let pumping = false;

  const scheduleIdle = (fn) => {
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(fn, { timeout: 1500 });
    } else {
      setTimeout(fn, 250);
    }
  };

  const pump = () => {
    if (pumping) return;
    pumping = true;
    try {
      while (active < MAX_CONCURRENT && cursor < queue.length) {
        const url = queue[cursor++];
        active++;
        let settled = false;
        const img = new Image();
        img.decoding = 'async';
        const done = () => {
          if (settled) return;
          settled = true;
          img.onload = null;
          img.onerror = null;
          active--;
          if (cursor < queue.length && !pumping) {
            pump();
          }
        };
        img.onload = done;
        img.onerror = done;
        img.src = url;
      }
    } finally {
      pumping = false;
    }
  };

  scheduleIdle(pump);
}

try { window.preloadCardStyleAssets = preloadCardStyleAssets; } catch (_) {}

/**
 * 为非王且带分数的牌追加分牌橙点标记（独立子节点，避免与 .selected::after 伪元素冲突）
 * @param {HTMLElement} el - 卡牌元素
 * @param {Object} card - 牌数据
 */
function appendScoreDot(el, card) {
  if (!el || !card || card.isJoker || !(card.score > 0)) return;
  const dot = document.createElement('span');
  dot.className = 'card-score-dot';
  dot.title = '分牌';
  el.appendChild(dot);
}

/**
 * 创建图片风格扑克牌 DOM 元素（含干净角标覆盖层）
 * @param {Object} card - 牌数据
 * @param {string} styleMode - 卡牌风格: dora | dogs | dora2
 * @param {string} imgSrc - 图片地址
 * @param {Object} opts - 选项
 */
function createImageCardEl(card, styleMode, imgSrc, opts = {}) {
  const el = document.createElement('div');
  el.className = `card ${styleMode}-card`;

  if (card.isJoker) {
    el.classList.add('is-joker');
  } else {
    if (opts.currentLevel && card.value === opts.currentLevel) {
      el.classList.add('trump-level');
    }
    if (card.score > 0) {
      el.classList.add('score-card');
    }
  }

  const img = document.createElement('img');
  img.src = imgSrc;
  img.alt = card.isJoker ? (card.jokerType === 'big' ? '大王' : '小王') : `${card.suit}_${card.value}`;
  img.draggable = false;
  img.decoding = 'async';
  img.loading = 'eager';

  el.appendChild(img);

  const corner = document.createElement('div');
  if (card.isJoker) {
    const isBig = card.jokerType === 'big';
    corner.className = isBig ? 'card-img-corner is-red' : 'card-img-corner';
    corner.innerHTML = isBig ? '<span>大</span><span>王</span>' : '<span>小</span><span>王</span>';
  } else {
    const isRed = card.suit === 'heart' || card.suit === 'diamond';
    corner.className = isRed ? 'card-img-corner is-red' : 'card-img-corner';
    const sym = SUIT_SYMBOL[card.suit] || '';
    corner.innerHTML = `<span>${escHtml(card.value)}</span><span>${sym}</span>`;
  }
  el.appendChild(corner);
  appendScoreDot(el, card);

  if (opts.selected) el.classList.add('selected');

  if (opts.scale && opts.scale !== 1) {
    el.style.transform = `scale(${opts.scale})`;
    el.style.transformOrigin = 'bottom center';
  }

  el.dataset.cardId = card.id;
  return el;
}

/**
 * 创建扑克牌 DOM 元素
 * @param {Object} card - 牌数据
 * @param {Object} opts - 选项: { selectable, selected, trumpSuit, currentLevel, scale }
 */
function createCardEl(card, opts = {}) {
  const styleMode = getCurrentCardStyleMode();
  const srcGetter = STYLE_CARD_SRC_GETTERS[styleMode];
  if (srcGetter) {
    return createImageCardEl(card, styleMode, srcGetter(card), opts);
  }

  const el = document.createElement('div');

  if (card.isJoker) {
    const isBig = card.jokerType === 'big';
    el.className = `card ${isBig ? 'big-joker' : 'small-joker'}`;
    const label = isBig ? '大' : '小';
    const color = isBig ? '#c00' : '#333';
    el.innerHTML = `
      <div class="card-corner tl" style="color:${color}">
        <span style="font-size:11px;font-weight:bold;">${label}</span>
        <span style="font-size:11px;">王</span>
      </div>
      <div class="card-center" style="display:flex;flex-direction:column;align-items:center;justify-content:center;color:${color};font-weight:bold;font-size:16px;line-height:1.2;">
        <span>${label}</span><span>王</span>
      </div>
      <div class="card-corner br" style="color:${color}">
        <span style="font-size:11px;font-weight:bold;">${label}</span>
        <span style="font-size:11px;">王</span>
      </div>
    `;
  } else {
    const sym = SUIT_SYMBOL[card.suit] || '';
    const isRed = card.suit === 'heart' || card.suit === 'diamond';
    el.className = `card ${card.suit}`;

    // 级牌标记
    if (opts.currentLevel && card.value === opts.currentLevel) {
      el.classList.add('trump-level');
    }

    // 分牌标记
    if (card.score > 0) {
      el.classList.add('score-card');
    }

    el.innerHTML = `
      <div class="card-corner tl">
        <span>${escHtml(card.value)}</span>
        <span>${sym}</span>
      </div>
      <div class="card-center">${sym}</div>
      <div class="card-corner br">
        <span>${escHtml(card.value)}</span>
        <span>${sym}</span>
      </div>
    `;
    appendScoreDot(el, card);
  }

  if (opts.selected) el.classList.add('selected');

  if (opts.scale && opts.scale !== 1) {
    el.style.transform = `scale(${opts.scale})`;
    el.style.transformOrigin = 'bottom center';
  }

  el.dataset.cardId = card.id;
  return el;
}

// 创建牌背面
function createCardBack(w, h) {
  const styleMode = getCurrentCardStyleMode();
  const backCfg = CARD_BACK_MAP[styleMode];
  if (backCfg) {
    const el = document.createElement('div');
    el.className = backCfg.cls;
    if (w) el.style.width = w + 'px';
    if (h) el.style.height = h + 'px';

    const img = document.createElement('img');
    img.src = getCdnAssetUrl(backCfg.src);
    img.alt = 'card back';
    img.draggable = false;
    img.decoding = 'async';
    img.style.cssText = 'width:100%;height:100%;object-fit:contain;display:block;border-radius:6px';

    el.appendChild(img);
    return el;
  }

  const el = document.createElement('div');
  el.className = 'card-back';
  if (w) el.style.width = w + 'px';
  if (h) el.style.height = h + 'px';
  return el;
}

// 渲染主花色显示
function renderTrumpInfo(suit, suitName) {
  const el = document.getElementById('trumpInfo');
  if (!el) return;
  const sym = SUIT_SYMBOL[suit] || '';
  const isRed = suit === 'heart' || suit === 'diamond';
  const color = isRed ? 'var(--suit-red, #d23b3b)' : 'var(--text-white)';
  el.innerHTML = `主花色：<span style="color:${color}; font-size:16px;">${sym} ${suitName || SUIT_NAME[suit] || ''}</span>`;
}

// ===================== WebSocket 包装 =====================

class GameSocket {
  constructor(onMessage, onOpen, onClose) {
    this._onMessage = onMessage;
    this._onOpen = onOpen;
    this._onClose = onClose;
    this._ws = null;
    this._reconnectTimer = null;
    this._closed = false;
    this._retryCount = 0;
    this._maxRetries = 20;
    this._hbTimer = null;
    this._hbMiss = 0;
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
        ? buildAuthWsUrl('/ws/huolong')
        : `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/huolong`;
      const ws = new WebSocket(url);
      this._ws = ws;

      ws.onopen = () => {
        if (this._ws !== ws || this._closed) return;
        this._connectedOnce = true;
        console.log('[WS] 已连接');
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
        } catch (err) {
          console.warn('[WS] 解析消息失败', err);
        }
      };

      ws.onclose = (e) => {
        if (this._ws !== ws) return;
        console.log('[WS] 连接断开', e.code);
        this._stopHeartbeat();
        if (!this._closed) {
          if (this._connectedOnce && this._onClose) this._onClose();
          this._scheduleReconnect();
        }
      };

      ws.onerror = (err) => {
        if (this._ws !== ws) return;
        console.error('[WS] 错误', err);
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
      if (!ok) {
        this._hbMiss++;
      }
      if (this._hbMiss >= 3) {
        this._closed = true;
        this._stopHeartbeat();
        if (typeof showNotification === 'function') {
          showNotification('连接超时，已自动退出登录', 'error', 4000);
        }
        try {
          sessionStorage.removeItem('site_user');
          sessionStorage.removeItem('hl_room_id');
          sessionStorage.removeItem('hl_position');
          sessionStorage.removeItem('hl_name');
        } catch (_) {}
        if (this._ws) this._ws.close();
        setTimeout(() => {
          location.href = '/login.html';
        }, 500);
      }
    }, 20000);
  }

  _stopHeartbeat() {
    if (this._hbTimer) {
      clearInterval(this._hbTimer);
      this._hbTimer = null;
    }
  }

  _scheduleReconnect() {
    if (this._closed || this._retryCount >= this._maxRetries) return;
    const delay = Math.min(1000 * Math.pow(1.5, this._retryCount), 15000);
    this._retryCount++;
    console.log(`[WS] 第${this._retryCount}次重连，${Math.round(delay / 1000)}秒后...`);
    this._reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  send(type, data = {}) {
    if (this._ws && this._ws.readyState === WebSocket.OPEN) {
      this._ws.send(JSON.stringify({ type, ...data }));
      return true;
    }
    return false;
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
