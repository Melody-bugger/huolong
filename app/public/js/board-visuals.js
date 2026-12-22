/* 棋类公共视觉模块（五子棋 / 围棋 / 象棋共用）：主题配色、HiDPI、偏好存储、样式浮层。零依赖，挂到 window.BoardVisuals */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'boardVisualPrefs';

  var MOVE_NUMBER_MODES = [
    { value: 'none', label: '不显示' },
    { value: 'last1', label: '仅最后' },
    { value: 'last10', label: '近10手' },
    { value: 'all', label: '全部' }
  ];

  var DEFAULT_PREFS = {
    theme: 'kaya',
    showCoords: null,
    showHover: true,
    pieceStyle: 'wood',
    moveNumberMode: 'none'
  };

  function normalizeMoveNumberMode(mode) {
    if (mode === 'last1' || mode === 'last10' || mode === 'all') return mode;
    return 'none';
  }

  var THEMES = {
    kaya: {
      id: 'kaya', name: '经典榧木',
      from: '#e6c882', to: '#d8b263',
      line: '#3e2f1c', coord: '#5a452a',
      grain: 0.045, grainColor: '#7a5a2c',
      wood: true
    },
    paper: {
      id: 'paper', name: '宣纸雅白',
      from: '#f6f1e4', to: '#ece5d5',
      line: '#524b40', coord: '#746c5f',
      grain: 0, grainColor: '#8a8170',
      wood: false
    },
    jade: {
      id: 'jade', name: '青竹护眼',
      from: '#d7e5d2', to: '#c4d8be',
      line: '#354836', coord: '#4f6650',
      grain: 0, grainColor: '#4f6650',
      wood: false
    },
    ink: {
      id: 'ink', name: '墨玉深色',
      from: '#2d333b', to: '#22272e',
      line: '#7b8591', coord: '#9aa4b0',
      grain: 0, grainColor: '#9aa4b0',
      wood: false
    }
  };
  var THEME_ORDER = ['kaya', 'paper', 'jade', 'ink'];

  function safeGetStorage() {
    try { return global.localStorage; } catch (_) { return null; }
  }

  function normalizePrefs(raw) {
    var out = {
      theme: DEFAULT_PREFS.theme,
      showCoords: DEFAULT_PREFS.showCoords,
      showHover: DEFAULT_PREFS.showHover,
      pieceStyle: DEFAULT_PREFS.pieceStyle,
      moveNumberMode: DEFAULT_PREFS.moveNumberMode
    };
    if (!raw || typeof raw !== 'object') return out;
    if (typeof raw.theme === 'string' && THEMES[raw.theme]) out.theme = raw.theme;
    if (raw.showCoords === true || raw.showCoords === false || raw.showCoords === null) out.showCoords = raw.showCoords;
    if (typeof raw.showHover === 'boolean') out.showHover = raw.showHover;
    if (raw.pieceStyle === 'wood' || raw.pieceStyle === 'contrast') out.pieceStyle = raw.pieceStyle;
    out.moveNumberMode = normalizeMoveNumberMode(raw.moveNumberMode);
    return out;
  }

  function readRaw() {
    var ls = safeGetStorage();
    if (!ls) return null;
    try {
      var txt = ls.getItem(STORAGE_KEY);
      if (!txt) return null;
      return JSON.parse(txt);
    } catch (_) {
      return null;
    }
  }

  function writeRaw(prefs) {
    var ls = safeGetStorage();
    if (!ls) return false;
    try {
      ls.setItem(STORAGE_KEY, JSON.stringify(prefs));
      return true;
    } catch (_) {
      return false;
    }
  }

  function getPrefs(game) {
    var prefs = normalizePrefs(readRaw());
    if (prefs.showCoords === null) {
      prefs.showCoords = (game === 'go');
    }
    return prefs;
  }

  function savePrefs(patch) {
    var cur = normalizePrefs(readRaw());
    if (patch && typeof patch === 'object') {
      if (typeof patch.theme === 'string' && THEMES[patch.theme]) cur.theme = patch.theme;
      if (patch.showCoords === true || patch.showCoords === false || patch.showCoords === null) cur.showCoords = patch.showCoords;
      if (typeof patch.showHover === 'boolean') cur.showHover = patch.showHover;
      if (patch.pieceStyle === 'wood' || patch.pieceStyle === 'contrast') cur.pieceStyle = patch.pieceStyle;
      if (patch.moveNumberMode !== undefined) cur.moveNumberMode = normalizeMoveNumberMode(patch.moveNumberMode);
    }
    writeRaw(cur);
    return cur;
  }

  function resetPrefs() {
    var ls = safeGetStorage();
    if (ls) {
      try { ls.removeItem(STORAGE_KEY); } catch (_) {}
    }
    return normalizePrefs(null);
  }

  function getTheme(id) {
    return THEMES[id] || THEMES[DEFAULT_PREFS.theme];
  }

  function shouldShowMoveNumber(moveIndex, totalMoves, mode) {
    var m = normalizeMoveNumberMode(mode);
    var idx = Number(moveIndex);
    var total = Number(totalMoves);
    if (m === 'none' || !Number.isFinite(idx) || !Number.isFinite(total) || idx <= 0 || total <= 0 || idx > total) return false;
    if (m === 'all') return true;
    if (m === 'last1') return idx === total;
    return idx >= Math.max(1, total - 9);
  }

  function drawMoveNumber(ctx, x, y, num, stoneColor, radius) {
    if (!ctx || typeof ctx.fillText !== 'function') return;
    var n = Number(num);
    if (!Number.isFinite(n) || n <= 0) return;
    var text = String(Math.round(n));
    var r = Number(radius) > 0 ? Number(radius) : 12;
    var size = Math.max(7, Math.round(r * (text.length >= 3 ? 0.68 : 0.86)));
    ctx.save();
    ctx.fillStyle = stoneColor === 1 ? '#ffffff' : '#111111';
    ctx.font = 'bold ' + size + 'px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  var MAX_PV_MOVES = 6;

  function parseGtpCoord(gtp) {
    if (gtp == null) return null;
    var s = String(gtp).trim().toUpperCase();
    if (!/^[A-HJ-T](1[0-9]|[1-9])$/.test(s)) return null;
    var col = s.charCodeAt(0) - 65;
    var rowNum = parseInt(s.slice(1), 10);
    if (col > 8) col -= 1;
    var row = 19 - rowNum;
    if (row < 0 || row >= 19 || col < 0 || col >= 19) return null;
    return { row: row, col: col };
  }

  function truncatePv(pv, maxMoves) {
    if (!Array.isArray(pv)) return [];
    var cap = Number(maxMoves);
    var limit = Number.isFinite(cap) && cap > 0 ? Math.min(Math.floor(cap), MAX_PV_MOVES) : MAX_PV_MOVES;
    return pv.slice(0, limit);
  }

  function parsePvMoves(pv, maxMoves) {
    if (!Array.isArray(pv)) return [];
    var cap = Number(maxMoves);
    var limit = Number.isFinite(cap) && cap > 0 ? Math.min(Math.floor(cap), MAX_PV_MOVES) : MAX_PV_MOVES;
    var out = [];
    for (var i = 0; i < pv.length && out.length < limit; i++) {
      var coord = parseGtpCoord(pv[i]);
      if (coord) out.push(coord);
    }
    return out;
  }

  function drawPvVariation(ctx, pvMoves, startColor, cellToPixel, radius, boardState) {
    if (!ctx || typeof cellToPixel !== 'function') return 0;
    var moves = parsePvMoves(pvMoves, MAX_PV_MOVES);
    if (!moves.length) return 0;
    var r = Number(radius) > 0 ? Number(radius) : 12;
    var color = startColor === 2 ? 2 : 1;
    var drawn = 0;
    ctx.save();
    ctx.globalAlpha = 0.72;
    for (var i = 0; i < moves.length; i++) {
      var m = moves[i];
      var tone = color;
      color = color === 1 ? 2 : 1;
      if (boardState && boardState[m.row] && boardState[m.row][m.col]) continue;
      var pos = cellToPixel(m.row, m.col);
      if (!pos) continue;
      var x = Array.isArray(pos) ? pos[0] : pos.x;
      var y = Array.isArray(pos) ? pos[1] : pos.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      ctx.save();
      ctx.fillStyle = 'rgba(0, 0, 0, 0.26)';
      ctx.beginPath();
      ctx.arc(x + 1.5, y + 2, r + 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = tone === 1 ? '#1f2329' : '#f7f7f4';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = tone === 1 ? 'rgba(0, 0, 0, 0.6)' : 'rgba(70, 62, 50, 0.45)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
      drawMoveNumber(ctx, x, y, i + 1, tone, r);
      drawn++;
    }
    ctx.restore();
    return drawn;
  }

  function formatEngineScore(score, firstSideLabel, secondSideLabel) {
    if (!score || typeof score !== 'object') return '';
    var first = firstSideLabel != null ? String(firstSideLabel) : '先手';
    var second = secondSideLabel != null ? String(secondSideLabel) : '后手';
    var value = Number(score.value);
    if (!Number.isFinite(value)) return '';
    if (score.type === 'mate') {
      if (value > 0) return first + ' 杀' + Math.abs(value);
      if (value < 0) return second + ' 杀' + Math.abs(value);
      return '';
    }
    if (score.type === 'cp') {
      var val = (value / 100).toFixed(1);
      if (value >= 0) return first + ' +' + val;
      return second + ' +' + Math.abs(value / 100).toFixed(1);
    }
    return '';
  }

  function resolveArrowPoint(pt) {
    if (!pt) return null;
    var x = Array.isArray(pt) ? Number(pt[0]) : Number(pt.x);
    var y = Array.isArray(pt) ? Number(pt[1]) : Number(pt.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x: x, y: y };
  }

  function roundedRectPath(ctx, x, y, w, h, r) {
    var rad = Math.min(r, w / 2, h / 2);
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function drawArrowBadge(ctx, x, y, text) {
    if (typeof ctx.moveTo !== 'function') return;
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.font = 'bold 11px "Microsoft YaHei", "PingFang SC", sans-serif';
    var hasMeasure = typeof ctx.measureText === 'function';
    var textW = hasMeasure ? ctx.measureText(text).width : text.length * 7;
    if (!Number.isFinite(textW)) textW = text.length * 7;
    var w = Math.ceil(textW + 12);
    var h = 18;
    var rx = x - w / 2;
    var ry = y - h / 2;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(rx, ry, w, h, 9);
    else roundedRectPath(ctx, rx, ry, w, h, 9);
    ctx.fillStyle = 'rgba(17, 24, 39, 0.88)';
    ctx.fill();
    if (typeof ctx.fillText === 'function') {
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x, y + 0.5);
    }
    ctx.restore();
  }

  function drawXiangqiArrow(ctx, fromPt, toPt, options) {
    if (!ctx || typeof ctx.beginPath !== 'function' || typeof ctx.lineTo !== 'function') return;
    var from = resolveArrowPoint(fromPt);
    var to = resolveArrowPoint(toPt);
    if (!from || !to) return;
    var opts = options || {};
    var color = typeof opts.color === 'string' && opts.color ? opts.color : '#22c55e';
    var lineWidth = Number(opts.lineWidth) > 0 ? Number(opts.lineWidth) : 6;
    var alpha = Number.isFinite(Number(opts.alpha)) ? Math.max(0, Math.min(1, Number(opts.alpha))) : 0.78;
    var badgeText = opts.badgeText == null ? '' : String(opts.badgeText);
    var headLen = Number(opts.headLen) > 0 ? Number(opts.headLen) : 14;
    var dx = to.x - from.x;
    var dy = to.y - from.y;
    var len = Math.sqrt(dx * dx + dy * dy);
    if (!Number.isFinite(len) || len < 1) return;
    var ux = dx / len;
    var uy = dy / len;
    var endX = to.x - ux * 8;
    var endY = to.y - uy * 8;
    var bodyLen = len - 8;
    if (bodyLen < 1) return;
    var efHeadLen = Math.min(headLen, Math.max(6, bodyLen * 0.55));
    var headBaseX = endX - ux * efHeadLen;
    var headBaseY = endY - uy * efHeadLen;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (bodyLen > efHeadLen * 0.5 && typeof ctx.stroke === 'function') {
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(headBaseX, headBaseY);
      ctx.stroke();
    }
    var halfW = Math.max(5, efHeadLen * 0.62);
    var px = -uy;
    var py = ux;
    ctx.beginPath();
    ctx.moveTo(endX, endY);
    ctx.lineTo(headBaseX + px * halfW, headBaseY + py * halfW);
    ctx.lineTo(headBaseX - px * halfW, headBaseY - py * halfW);
    ctx.closePath();
    if (typeof ctx.fill === 'function') ctx.fill();
    ctx.restore();
    if (badgeText) {
      var bx = from.x + (endX - from.x) * 0.65;
      var by = from.y + (endY - from.y) * 0.65;
      drawArrowBadge(ctx, bx, by, badgeText);
    }
  }

  function normalizeGomokuPvMoves(pvMoves, limit) {
    if (!Array.isArray(pvMoves)) return [];
    var out = [];
    for (var i = 0; i < pvMoves.length && out.length < limit; i++) {
      var m = pvMoves[i];
      var row;
      var col;
      if (m && typeof m === 'object') {
        row = Number(m.row);
        col = Number(m.col);
      } else if (typeof m === 'string') {
        var mm = /^([a-oA-O])(\d{1,2})$/.exec(m.trim());
        if (!mm) continue;
        col = mm[1].toLowerCase().charCodeAt(0) - 97;
        row = 15 - parseInt(mm[2], 10);
      } else {
        continue;
      }
      if (!Number.isInteger(row) || !Number.isInteger(col)) continue;
      if (row < 0 || row >= 15 || col < 0 || col >= 15) continue;
      out.push({ row: row, col: col });
    }
    return out;
  }

  function drawGomokuPv(ctx, pvMoves, startColor, cellToPixel, radius) {
    if (!ctx || typeof cellToPixel !== 'function') return 0;
    var moves = normalizeGomokuPvMoves(pvMoves, MAX_PV_MOVES);
    if (!moves.length) return 0;
    var r = Number(radius) > 0 ? Number(radius) : 12;
    var color = startColor === 2 ? 2 : 1;
    var drawn = 0;
    ctx.save();
    ctx.globalAlpha = 0.72;
    for (var i = 0; i < moves.length; i++) {
      var m = moves[i];
      var tone = color;
      color = color === 1 ? 2 : 1;
      var pos = cellToPixel(m.row, m.col);
      if (!pos) continue;
      var x = Array.isArray(pos) ? pos[0] : pos.x;
      var y = Array.isArray(pos) ? pos[1] : pos.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      ctx.save();
      if (typeof ctx.beginPath === 'function' && typeof ctx.arc === 'function') {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.26)';
        ctx.beginPath();
        ctx.arc(x + 1.5, y + 2, r + 0.3, 0, Math.PI * 2);
        if (typeof ctx.fill === 'function') ctx.fill();
        ctx.fillStyle = tone === 1 ? '#1f2329' : '#f7f7f4';
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        if (typeof ctx.fill === 'function') ctx.fill();
        ctx.strokeStyle = tone === 1 ? 'rgba(0, 0, 0, 0.6)' : 'rgba(70, 62, 50, 0.45)';
        ctx.lineWidth = 1;
        if (typeof ctx.stroke === 'function') ctx.stroke();
      }
      ctx.restore();
      drawMoveNumber(ctx, x, y, i + 1, tone, r);
      drawn++;
    }
    ctx.restore();
    return drawn;
  }

  function setupHiDpiCanvas(canvas, ctx, logicalWidth, logicalHeight) {
    var dpr = Math.min(global.devicePixelRatio || 1, 2);
    if (!(dpr > 0)) dpr = 1;
    canvas.width = Math.round(logicalWidth * dpr);
    canvas.height = Math.round(logicalHeight * dpr);
    canvas.style.width = logicalWidth + 'px';
    canvas.style.height = logicalHeight + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return dpr;
  }

  function drawBoardBackground(ctx, logicalWidth, logicalHeight, theme) {
    var t = (typeof theme === 'string') ? getTheme(theme) : (theme || getTheme(null));
    ctx.save();

    var grad = ctx.createLinearGradient(0, 0, logicalWidth, logicalHeight);
    grad.addColorStop(0, t.from);
    grad.addColorStop(1, t.to);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, logicalWidth, logicalHeight);

    if (t.wood && t.grain > 0) {
      ctx.save();
      ctx.strokeStyle = t.grainColor;
      ctx.lineWidth = 1;
      ctx.globalAlpha = t.grain;
      var rows = Math.max(6, Math.round(logicalHeight / 26));
      for (var i = 0; i < rows; i++) {
        var y0 = (i + 0.5) * (logicalHeight / rows);
        var amp = 2.2 + (i % 3) * 1.1;
        ctx.beginPath();
        ctx.moveTo(0, y0);
        ctx.bezierCurveTo(logicalWidth * 0.3, y0 - amp, logicalWidth * 0.42, y0 + amp * 1.4, logicalWidth * 0.6, y0 + amp * 0.3);
        ctx.bezierCurveTo(logicalWidth * 0.76, y0 - amp * 0.9, logicalWidth * 0.88, y0 + amp, logicalWidth, y0 - amp * 0.4);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.save();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.18)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, logicalWidth - 1, logicalHeight - 1);
    ctx.restore();

    ctx.restore();
  }

  var activeOverlayCloser = null;

  function mountSettingsControl(containerEl, options) {
    if (!containerEl) return null;
    var opts = options || {};
    var game = opts.game || '';
    var onChange = typeof opts.onChange === 'function' ? opts.onChange : function () {};

    var old = containerEl.querySelector('.board-style-wrap');
    if (old && old.parentNode) old.parentNode.removeChild(old);

    var wrap = document.createElement('div');
    wrap.className = 'board-style-wrap';

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'board-style-btn';
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');
    btn.textContent = '样式';
    wrap.appendChild(btn);

    var panel = document.createElement('div');
    panel.className = 'board-style-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '棋盘样式');
    wrap.appendChild(panel);

    var title = document.createElement('div');
    title.className = 'bsp-title';
    title.textContent = '棋盘样式';
    panel.appendChild(title);

    var swatchRow = document.createElement('div');
    swatchRow.className = 'bsp-swatches';
    panel.appendChild(swatchRow);

    var checks = document.createElement('div');
    checks.className = 'bsp-checks';
    panel.appendChild(checks);

    function currentGamePrefs() {
      return getPrefs(game);
    }

    function isOpen() {
      return panel.classList.contains('open');
    }

    function close() {
      if (!isOpen()) return;
      panel.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', onDocDown, true);
      document.removeEventListener('keydown', onKey, true);
      if (activeOverlayCloser === close) activeOverlayCloser = null;
    }

    function placePanel() {
      if (typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 600px)').matches) {
        panel.classList.remove('above', 'align-left');
        return;
      }
      panel.classList.remove('above', 'align-left');
      var br = btn.getBoundingClientRect();
      var vw = window.innerWidth || document.documentElement.clientWidth || 0;
      var vh = window.innerHeight || document.documentElement.clientHeight || 0;
      var panelH = panel.offsetHeight || 220;
      var panelW = panel.offsetWidth || 228;
      if (br.right - panelW < 8) panel.classList.add('align-left');
      var belowSpace = vh - br.bottom;
      if (belowSpace < panelH + 16 && br.top > panelH + 16) panel.classList.add('above');
    }

    function open() {
      if (activeOverlayCloser && activeOverlayCloser !== close) activeOverlayCloser();
      panel.classList.add('open');
      placePanel();
      btn.setAttribute('aria-expanded', 'true');
      activeOverlayCloser = close;
      setTimeout(function () {
        document.addEventListener('pointerdown', onDocDown, true);
        document.addEventListener('keydown', onKey, true);
      }, 0);
    }

    function onDocDown(e) {
      if (!wrap.contains(e.target)) close();
    }

    function onKey(e) {
      if (e.key === 'Escape' || e.key === 'Esc') {
        close();
        try { btn.focus(); } catch (_) {}
      }
    }

    function renderState() {
      var p = currentGamePrefs();
      var swatches = swatchRow.querySelectorAll('.bsp-swatch');
      for (var i = 0; i < swatches.length; i++) {
        var sw = swatches[i];
        var on = sw.getAttribute('data-theme') === p.theme;
        sw.classList.toggle('active', on);
        sw.setAttribute('aria-checked', on ? 'true' : 'false');
      }
      var cbCoords = panel.querySelector('input[data-pref="showCoords"]');
      if (cbCoords) cbCoords.checked = !!p.showCoords;
      var cbHover = panel.querySelector('input[data-pref="showHover"]');
      if (cbHover) cbHover.checked = !!p.showHover;
      var styleInputs = panel.querySelectorAll('input[name="bsp-piece-style"]');
      for (var j = 0; j < styleInputs.length; j++) {
        styleInputs[j].checked = styleInputs[j].value === p.pieceStyle;
      }
      var modeBtns = panel.querySelectorAll('[data-move-mode]');
      for (var k = 0; k < modeBtns.length; k++) {
        var mb = modeBtns[k];
        var mOn = mb.getAttribute('data-move-mode') === p.moveNumberMode;
        mb.classList.toggle('active', mOn);
        mb.setAttribute('aria-pressed', mOn ? 'true' : 'false');
        mb.style.borderColor = mOn ? 'var(--panel-title, #f0d47e)' : 'rgba(128, 128, 128, 0.35)';
        mb.style.background = mOn ? 'rgba(128, 128, 128, 0.22)' : 'transparent';
        mb.style.fontWeight = mOn ? '700' : '400';
      }
    }

    function emit() {
      renderState();
      try { onChange(currentGamePrefs()); } catch (_) {}
    }

    THEME_ORDER.forEach(function (id) {
      var t = THEMES[id];
      var sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'bsp-swatch';
      sw.setAttribute('role', 'radio');
      sw.setAttribute('aria-checked', 'false');
      sw.setAttribute('data-theme', id);
      sw.title = t.name;
      var chip = document.createElement('span');
      chip.className = 'bsp-chip';
      chip.style.background = 'linear-gradient(135deg, ' + t.from + ', ' + t.to + ')';
      var lineChip = document.createElement('span');
      lineChip.className = 'bsp-chip-line';
      lineChip.style.background = t.line;
      chip.appendChild(lineChip);
      sw.appendChild(chip);
      var lb = document.createElement('span');
      lb.className = 'bsp-swatch-label';
      lb.textContent = t.name;
      sw.appendChild(lb);
      sw.addEventListener('click', function () {
        savePrefs({ theme: id });
        emit();
      });
      swatchRow.appendChild(sw);
    });

    function addCheck(key, label) {
      var lab = document.createElement('label');
      lab.className = 'bsp-check';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.setAttribute('data-pref', key);
      cb.addEventListener('change', function () {
        var patch = {};
        patch[key] = cb.checked;
        savePrefs(patch);
        emit();
      });
      lab.appendChild(cb);
      var sp = document.createElement('span');
      sp.textContent = label;
      lab.appendChild(sp);
      checks.appendChild(lab);
    }

    addCheck('showCoords', '显示坐标刻度');
    addCheck('showHover', '落子悬停预览');

    var moveRow = document.createElement('div');
    moveRow.className = 'bsp-styles bsp-move-modes';
    var moveTitle = document.createElement('div');
    moveTitle.className = 'bsp-subtitle';
    moveTitle.textContent = '手数显示';
    moveRow.appendChild(moveTitle);
    var segWrap = document.createElement('div');
    segWrap.className = 'bsp-move-mode-group';
    segWrap.setAttribute('role', 'group');
    segWrap.setAttribute('aria-label', '手数显示模式');
    segWrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;';
    MOVE_NUMBER_MODES.forEach(function (o) {
      var mb = document.createElement('button');
      mb.type = 'button';
      mb.className = 'bsp-move-mode-btn';
      mb.setAttribute('data-move-mode', o.value);
      mb.setAttribute('aria-pressed', 'false');
      mb.textContent = o.label;
      mb.style.cssText = 'flex:1 1 auto;min-width:0;padding:4px 6px;border-radius:8px;border:1px solid rgba(128,128,128,0.35);background:transparent;color:inherit;font:inherit;font-size:11px;line-height:1.3;cursor:pointer;white-space:nowrap;';
      mb.addEventListener('click', function () {
        savePrefs({ moveNumberMode: o.value });
        emit();
      });
      segWrap.appendChild(mb);
    });
    moveRow.appendChild(segWrap);
    panel.appendChild(moveRow);

    if (game === 'xiangqi') {
      var styleRow = document.createElement('div');
      styleRow.className = 'bsp-styles';
      var styleTitle = document.createElement('div');
      styleTitle.className = 'bsp-subtitle';
      styleTitle.textContent = '棋子风格';
      styleRow.appendChild(styleTitle);
      var options2 = [
        { value: 'wood', label: '经典木刻' },
        { value: 'contrast', label: '高对比大字' }
      ];
      options2.forEach(function (o) {
        var lab = document.createElement('label');
        lab.className = 'bsp-check bsp-radio';
        var r = document.createElement('input');
        r.type = 'radio';
        r.name = 'bsp-piece-style';
        r.value = o.value;
        r.addEventListener('change', function () {
          if (r.checked) {
            savePrefs({ pieceStyle: o.value });
            emit();
          }
        });
        lab.appendChild(r);
        var sp = document.createElement('span');
        sp.textContent = o.label;
        lab.appendChild(sp);
        styleRow.appendChild(lab);
      });
      panel.appendChild(styleRow);
    }

    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (isOpen()) close(); else open();
    });

    renderState();
    containerEl.appendChild(wrap);

    return { close: close, refresh: renderState, element: wrap };
  }

  global.BoardVisuals = {
    STORAGE_KEY: STORAGE_KEY,
    DEFAULT_PREFS: DEFAULT_PREFS,
    THEMES: THEMES,
    THEME_ORDER: THEME_ORDER,
    MOVE_NUMBER_MODES: MOVE_NUMBER_MODES,
    getPrefs: getPrefs,
    savePrefs: savePrefs,
    resetPrefs: resetPrefs,
    getTheme: getTheme,
    normalizeMoveNumberMode: normalizeMoveNumberMode,
    shouldShowMoveNumber: shouldShowMoveNumber,
    drawMoveNumber: drawMoveNumber,
    MAX_PV_MOVES: MAX_PV_MOVES,
    truncatePv: truncatePv,
    parseGtpCoord: parseGtpCoord,
    parsePvMoves: parsePvMoves,
    drawPvVariation: drawPvVariation,
    formatEngineScore: formatEngineScore,
    drawXiangqiArrow: drawXiangqiArrow,
    drawGomokuPv: drawGomokuPv,
    setupHiDpiCanvas: setupHiDpiCanvas,
    drawBoardBackground: drawBoardBackground,
    mountSettingsControl: mountSettingsControl
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.BoardVisuals;
    module.exports.BoardVisuals = global.BoardVisuals;
  }
})(typeof window !== 'undefined' ? window : this);
