/* 阶段 83 棋类三栏对局室公共组件（零依赖，挂载到 window.BoardPanels）
 * 左栏：对手/己方棋手卡（执色徽章、昵称、AI 徽标、当前行棋方高亮、本步倒计时+进度条、累计用时）+ 局势卡 + 移动端迷你条
 * 右栏：着法棋谱流（每两手一行，自动滚动最新，悬停/点击 onPreviewMove 预览）+ 聊天区（静音开关、礼仪短语、输入框、1s 防连点）
 * 移动端（<1100px）：左右侧栏隐藏为抽屉（顶栏 boardDrawerHost 按钮打开，棋谱/聊天 Tab 切换，未读红点）
 * 安全：所有用户输入（聊天消息、昵称、着法文本）一律 textContent，绝不使用 innerHTML 拼用户输入。
 */
(function (global) {
  'use strict';

  var GO_COLS = 'ABCDEFGHJKLMNOPQRST';
  var GOMOKU_COLS = 'ABCDEFGHIJKLMNO';
  var PHRASES = ['请多指教', '好棋！', '抱歉久等了', '承让了'];
  var MUTE_KEY = 'boardChatMuted';
  var SEND_COOLDOWN_MS = 1000;
  var CHAT_MAX_LEN = 80;

  function pad2(n) {
    n = Math.max(0, Math.floor(Number(n) || 0));
    return n < 10 ? '0' + n : String(n);
  }

  function fmtMs(ms) {
    var total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    var m = Math.floor(total / 60);
    var s = total % 60;
    return pad2(m) + ':' + pad2(s);
  }

  function fmtSec(sec) {
    var total = Math.max(0, Math.ceil(Number(sec) || 0));
    var m = Math.floor(total / 60);
    var s = total % 60;
    return pad2(m) + ':' + pad2(s);
  }

  function fmtTime(ts) {
    var d = new Date(Number(ts) || Date.now());
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function readMuted() {
    try { return global.localStorage && global.localStorage.getItem(MUTE_KEY) === '1'; } catch (_) { return false; }
  }

  function saveMuted(v) {
    try { if (global.localStorage) global.localStorage.setItem(MUTE_KEY, v ? '1' : '0'); } catch (_) {}
  }

  function makePanelsModule() {
    /* ---------- 坐标/记谱格式化（纯函数） ---------- */
    function goCoord(move) {
      if (!move || move.pass || move.row == null || move.col == null) return 'Pass';
      var c = Number(move.col), r = Number(move.row);
      if (!(c >= 0 && c < 19 && r >= 0 && r < 19)) return '(' + r + ',' + c + ')';
      return GO_COLS[c] + (19 - r);
    }

    function gomokuCoord(move) {
      if (!move || move.row == null || move.col == null) return '?';
      var c = Number(move.col), r = Number(move.row);
      if (!(c >= 0 && c < 15 && r >= 0 && r < 15)) return '(' + r + ',' + c + ')';
      return GOMOKU_COLS[c] + (15 - r);
    }

    function xqFallback(move) {
      if (!move) return '?';
      var side = move.color === 1 || move.color === 'red' ? '红' : '黑';
      var ch = typeof move.piece === 'number' ? xqPieceChar(move.piece) : (move.piece || '');
      return side + ch + ' (' + move.fromRow + ',' + move.fromCol + ')→(' + move.toRow + ',' + move.toCol + ')';
    }

    function xqPieceChar(piece) {
      // 象棋棋子编码与 xiangqi/game.js getPieceChar 对齐：1-7 红（帅仕相马车炮兵），8-14 黑（将士象马车炮卒）
      var map = { 1: '帅', 2: '仕', 3: '相', 4: '马', 5: '车', 6: '炮', 7: '兵', 8: '将', 9: '士', 10: '象', 11: '马', 12: '车', 13: '炮', 14: '卒' };
      return map[Number(piece)] || '';
    }

    function xqMove(move) {
      try {
        if (!move || move.fromRow == null || move.fromCol == null || move.toRow == null || move.toCol == null) return xqFallback(move);
        var isRed = move.color === 1 || move.color === 'red';
        var sideCh = isRed ? '红' : '黑';
        var ch = typeof move.piece === 'number' ? xqPieceChar(move.piece) : '';
        // 纵线中文记谱：红方从右到左 一~九（col 8→1），黑方从左到右 1~9（col 0→9）
        var cn = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
        var fromLine = isRed ? (9 - Number(move.fromCol)) : (Number(move.fromCol) + 1);
        var toLine = isRed ? (9 - Number(move.toCol)) : (Number(move.toCol) + 1);
        var step = Math.abs(Number(move.toRow) - Number(move.fromRow));
        var dirCh = Number(move.toRow) === Number(move.fromRow) ? '平' : (isRed ? (Number(move.toRow) < Number(move.fromRow) ? '进' : '退') : (Number(move.toRow) > Number(move.fromRow) ? '进' : '退'));
        var pieceName = ch;
        var lineName = function (n) { return isRed ? cn[n - 1] : String(n); };
        // 车/炮/兵/卒/帅/将直行：平走写目标纵线，进/退写步数；马/仕/士/相/象斜行：写目标纵线
        var straightPiece = pieceName === '车' || pieceName === '炮' || pieceName === '兵' || pieceName === '卒' || pieceName === '帅' || pieceName === '将';
        var toPart = dirCh === '平' ? lineName(toLine) : (straightPiece ? lineName(step) : lineName(toLine));
        if (!pieceName || !fromLine || !toPart) return xqFallback(move);
        return sideCh + pieceName + lineName(fromLine) + dirCh + toPart;
      } catch (_) {
        return xqFallback(move);
      }
    }

    function formatMove(game, move) {
      if (!move) return '';
      if (game === 'go') return goCoord(move);
      if (game === 'gomoku') return gomokuCoord(move);
      return xqMove(move);
    }

    function sideOf(game, moveOrSide) {
      if (game === 'xiangqi') {
        if (moveOrSide === 1 || moveOrSide === 'red' || moveOrSide === 'RED') return 'red';
        return 'black';
      }
      return moveOrSide === 1 || moveOrSide === 'black' || moveOrSide === 'BLACK' ? 'black' : 'white';
    }

    function sideLabel(game, side) {
      if (game === 'xiangqi') return side === 'red' ? '红' : '黑';
      return side === 'black' ? '黑' : '白';
    }

    function sideColorClass(side) {
      return side === 'red' ? 'is-red' : (side === 'black' ? 'is-black' : 'is-white');
    }

    function formatCaptures(game, moveHistory) {
      if (game !== 'xiangqi' || !Array.isArray(moveHistory)) return { red: [], black: [] };
      var red = [], black = [];
      for (var i = 0; i < moveHistory.length; i++) {
        var mv = moveHistory[i];
        if (!mv || mv.captured == null || mv.captured === 0) continue;
        var ch = typeof mv.captured === 'number' ? xqPieceChar(mv.captured) : String(mv.captured);
        if (!ch) continue;
        if (mv.color === 1 || mv.color === 'red') red.push(ch); else black.push(ch);
      }
      return { red: red, black: black };
    }

    /* ---------- 面板状态 ---------- */
    function mount(opts) {
      opts = opts || {};
      var game = opts.game === 'gomoku' || opts.game === 'xiangqi' ? opts.game : 'go';
      var leftEl = opts.leftEl || null;
      var rightEl = opts.rightEl || null;
      var mobileBarEl = opts.mobileBarEl || null;
      var drawerBtnHostEl = opts.drawerBtnHostEl || null;
      var onSendChat = typeof opts.onSendChat === 'function' ? opts.onSendChat : function () {};
      var onPreviewMove = typeof opts.onPreviewMove === 'function' ? opts.onPreviewMove : function () {};

      var state = null;
      var lastChatState = null;
      var meta = { mySide: null, isSpectator: false, spectatorCount: 0 };
      var chatList = [];
      var muted = readMuted();
      var chatUnread = false;
      var lastSendAt = 0;
      var previewIdx = -1;
      var hintEvalMoveCount = null;
      var hintEvalStateRef = null;
      var tickLastSec = null;
      var timerId = null;
      var destroyed = false;
      var drawerOpen = false;
      var drawerTab = 'chat';
      var nodes = {};

      /* ---------- 构建 DOM（仅 textContent / 静态结构） ---------- */
      function buildPlayerCard(role) {
        var card = el('div', 'bp-player-card bp-' + role);
        var head = el('div', 'bp-player-head');
        var badge = el('span', 'bp-side-badge');
        var nameWrap = el('div', 'bp-player-names');
        var name = el('span', 'bp-player-name');
        var aiTag = el('span', 'bp-ai-tag hidden', 'AI');
        var turnTag = el('span', 'bp-turn-tag hidden', '行棋中');
        nameWrap.appendChild(name); nameWrap.appendChild(aiTag); nameWrap.appendChild(turnTag);
        head.appendChild(badge); head.appendChild(nameWrap);
        var clock = el('div', 'bp-clock');
        var clockTime = el('span', 'bp-clock-time', '00:00');
        var clockTotal = el('span', 'bp-clock-total', '总用时 00:00');
        var bar = el('div', 'bp-clock-bar'); var barFill = el('div', 'bp-clock-fill');
        bar.appendChild(barFill);
        clock.appendChild(clockTime); clock.appendChild(clockTotal); clock.appendChild(bar);
        card.appendChild(head); card.appendChild(clock);
        return { root: card, badge: badge, name: name, aiTag: aiTag, turnTag: turnTag, clockTime: clockTime, clockTotal: clockTotal, barFill: barFill, bar: bar };
      }

      function buildStatusCard() {
        var card = el('div', 'bp-status-card');
        var title = el('div', 'bp-card-title', '局势');
        var rows = el('div', 'bp-status-rows');
        var evalWrap = el('div', 'bp-eval-wrap hidden');
        evalWrap.setAttribute('aria-hidden', 'true');
        var evalBar = el('div', 'bp-eval-bar');
        var evalFill = el('div', 'bp-eval-fill');
        var evalText = el('div', 'bp-eval-text', '');
        evalBar.appendChild(evalFill);
        evalWrap.appendChild(evalBar);
        evalWrap.appendChild(evalText);
        card.appendChild(title); card.appendChild(rows); card.appendChild(evalWrap);
        return { root: card, rows: rows, evalWrap: evalWrap, evalFill: evalFill, evalText: evalText };
      }

      function buildRecordSection() {
        var sec = el('section', 'bp-panel-section bp-record-section');
        var head = el('div', 'bp-section-head');
        head.appendChild(el('span', 'bp-section-title', '棋谱'));
        var list = el('div', 'bp-move-list');
        list.setAttribute('role', 'list');
        sec.appendChild(head); sec.appendChild(list);
        return { root: sec, list: list, head: head };
      }

      function buildChatSection() {
        var sec = el('section', 'bp-panel-section bp-chat-section');
        var head = el('div', 'bp-section-head');
        head.appendChild(el('span', 'bp-section-title', '聊天'));
        var muteBtn = el('button', 'bp-chat-mute-btn', muted ? '🔔 开启' : '🔇 屏蔽');
        muteBtn.type = 'button';
        muteBtn.addEventListener('click', function () {
          muted = !muted; saveMuted(muted);
          updateChatMuteUI();
        });
        head.appendChild(muteBtn);
        var msgs = el('div', 'bp-chat-messages');
        msgs.setAttribute('aria-live', 'polite');
        var mutedNote = el('div', 'bp-chat-muted-note hidden', '已静音聊天');
        var phrases = el('div', 'bp-chat-phrases');
        PHRASES.forEach(function (p) {
          var b = el('button', 'bp-chat-phrase', p);
          b.type = 'button';
          b.addEventListener('click', function () { sendChat(p); });
          phrases.appendChild(b);
        });
        var form = el('div', 'bp-chat-form');
        var input = el('input', 'bp-chat-input');
        input.type = 'text'; input.maxLength = CHAT_MAX_LEN; input.placeholder = '说点什么…（Enter 发送）';
        input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); sendChat(input.value); } });
        var sendBtn = el('button', 'bp-chat-send', '发送');
        sendBtn.type = 'button';
        sendBtn.addEventListener('click', function () { sendChat(input.value); });
        form.appendChild(input); form.appendChild(sendBtn);
        sec.appendChild(head); sec.appendChild(mutedNote); sec.appendChild(msgs); sec.appendChild(phrases); sec.appendChild(form);
        return { root: sec, list: msgs, input: input, sendBtn: sendBtn, muteBtn: muteBtn, mutedNote: mutedNote, phrases: phrases };
      }

      var leftOpp = buildPlayerCard('opponent');
      var leftMe = buildPlayerCard('me');
      var statusCard = buildStatusCard();
      var recordSection = buildRecordSection();
      var chatSection = buildChatSection();
      nodes.leftOpp = leftOpp; nodes.leftMe = leftMe; nodes.status = statusCard; nodes.record = recordSection; nodes.chat = chatSection;

      if (leftEl) {
        clear(leftEl);
        leftEl.appendChild(leftOpp.root);
        leftEl.appendChild(statusCard.root);
        leftEl.appendChild(leftMe.root);
      }
      if (rightEl) {
        clear(rightEl);
        rightEl.appendChild(recordSection.root);
        rightEl.appendChild(chatSection.root);
      }

      /* ---------- 移动端迷你条 + 抽屉 ---------- */
      var mini = el('div', 'bp-mobile-inner');
      var miniOpp = el('span', 'bp-mini-name bp-mini-opp', '等待中…');
      var miniMe = el('span', 'bp-mini-name bp-mini-me', '等待中…');
      var miniClock = el('span', 'bp-mini-clock', '00:00');
      var miniEval = el('span', 'bp-mini-info bp-mini-eval hidden', '');
      miniEval.style.marginLeft = '0';
      var miniInfo = el('span', 'bp-mini-info', '第 0 手');
      mini.appendChild(miniOpp); mini.appendChild(miniMe); mini.appendChild(miniClock); mini.appendChild(miniEval); mini.appendChild(miniInfo);
      if (mobileBarEl) { clear(mobileBarEl); mobileBarEl.appendChild(mini); }

      var drawerBtn = null;
      if (drawerBtnHostEl) {
        clear(drawerBtnHostEl);
        drawerBtn = el('button', 'bp-drawer-btn', '棋谱/聊天');
        drawerBtn.type = 'button';
        drawerBtn.setAttribute('aria-expanded', 'false');
        drawerBtn.addEventListener('click', function () { setDrawerOpen(!drawerOpen); });
        drawerBtnHostEl.appendChild(drawerBtn);
      }

      var drawer = el('div', 'bp-drawer hidden');
      drawer.setAttribute('role', 'dialog');
      drawer.setAttribute('aria-label', '棋谱与聊天');
      var drawerBackdrop = el('div', 'bp-drawer-backdrop');
      var drawerPanel = el('div', 'bp-drawer-panel');
      var drawerHead = el('div', 'bp-drawer-head');
      var tabRecord = el('button', 'bp-drawer-tab', '棋谱');
      var tabChat = el('button', 'bp-drawer-tab', '聊天');
      var drawerClose = el('button', 'bp-drawer-close', '✕');
      tabRecord.type = 'button'; tabChat.type = 'button'; drawerClose.type = 'button';
      tabRecord.addEventListener('click', function () { drawerTab = 'record'; syncDrawer(); });
      tabChat.addEventListener('click', function () { drawerTab = 'chat'; chatUnread = false; syncDrawer(); });
      drawerClose.addEventListener('click', function () { setDrawerOpen(false); });
      drawerBackdrop.addEventListener('click', function () { setDrawerOpen(false); });
      drawerHead.appendChild(tabRecord); drawerHead.appendChild(tabChat); drawerHead.appendChild(drawerClose);
      var drawerBody = el('div', 'bp-drawer-body');
      drawerPanel.appendChild(drawerHead); drawerPanel.appendChild(drawerBody);
      drawer.appendChild(drawerBackdrop); drawer.appendChild(drawerPanel);

      function mountDrawer() {
        if (drawer.parentNode) return;
        var host = global.document && global.document.body;
        if (host) host.appendChild(drawer);
      }

      function setDrawerOpen(open) {
        drawerOpen = Boolean(open);
        mountDrawer();
        drawer.classList.toggle('open', drawerOpen);
        drawer.classList.toggle('hidden', !drawerOpen);
        if (drawerBtn) drawerBtn.setAttribute('aria-expanded', drawerOpen ? 'true' : 'false');
        if (drawerOpen) {
          if (drawerTab === 'chat') { chatUnread = false; }
          syncDrawer();
        } else {
          restoreSections();
          updateDrawerButton();
        }
      }

      function syncDrawer() {
        tabRecord.classList.toggle('active', drawerTab === 'record');
        tabChat.classList.toggle('active', drawerTab === 'chat');
        // 切换 Tab 前先把两区段放回右栏，保证顺序与关闭后桌面布局一致
        restoreSections();
        var src = drawerTab === 'record' ? recordSection.root : chatSection.root;
        src.classList.add('bp-in-drawer');
        drawerBody.appendChild(src);
        updateDrawerButton();
      }

      function restoreSections() {
        recordSection.root.classList.remove('bp-in-drawer');
        chatSection.root.classList.remove('bp-in-drawer');
        clear(drawerBody);
        if (rightEl) {
          clear(rightEl);
          rightEl.appendChild(recordSection.root);
          rightEl.appendChild(chatSection.root);
        }
      }

      function onWideViewportChange(e) {
        if (e && e.matches && drawerOpen) setDrawerOpen(false);
      }

      function updateDrawerButton() {
        if (!drawerBtn) return;
        drawerBtn.textContent = chatUnread ? '棋谱/聊天 •' : '棋谱/聊天';
        drawerBtn.classList.toggle('has-unread', chatUnread);
      }

      /* ---------- 计时 ---------- */
      function nowMs() {
        return Date.now();
      }

      function elapsedKey(side) {
        if (game === 'xiangqi') return side;
        return side === 'black' ? 1 : 2;
      }

      function elapsedFor(side) {
        var base = 0;
        if (state && state.elapsedMs && side) {
          var map = state.elapsedMs;
          var key = elapsedKey(side);
          base = Number(map[side] != null ? map[side] : map[key]) || 0;
        }
        if (state && !state.winner && state.turnStartedAt && side && side === sideOf(game, state.currentColor)) {
          base += Math.max(0, nowMs() - Number(state.turnStartedAt));
        }
        return base;
      }

      function isUnlimitedTime() {
        return !!(state && state.turnTimeoutSec === 0);
      }

      function remainSecForCurrent() {
        if (!state) return null;
        if (isUnlimitedTime()) return null;
        if (state.winner || !state.turnDeadlineAt) return null;
        return Math.max(0, Math.ceil((Number(state.turnDeadlineAt) - nowMs()) / 1000));
      }

      function tick() {
        if (destroyed || !state) return;
        if (typeof global.document !== 'undefined' && global.document.hidden) return;
        renderClocks();
        var remain = remainSecForCurrent();
        var curSide = sideOf(game, state.currentColor);
        var isMyTurn = !meta.isSpectator && meta.mySide && curSide === meta.mySide && !state.winner;
        if (isMyTurn && remain != null && remain >= 1 && remain <= 10 && remain !== tickLastSec) {
          tickLastSec = remain;
          if (global.SoundFX && typeof global.SoundFX.playTick === 'function') {
            try { global.SoundFX.playTick(); } catch (_) {}
          }
        }
        if (remain == null) tickLastSec = null;
      }

      function renderClocks() {
        if (!state) return;
        var curSide = sideOf(game, state.currentColor);
        var opp = nodes.leftOpp, me = nodes.leftMe;
        var sides = meta.sideOrder || defaultSideOrder();
        applyCard(opp, sides.oppSide, curSide);
        applyCard(me, sides.meSide, curSide);
        var unlimited = isUnlimitedTime();
        [opp, me].forEach(function (card) {
          card.clockTime.classList.toggle('hidden', unlimited);
          card.bar.classList.toggle('hidden', unlimited);
        });
        var remain = remainSecForCurrent();
        var curCard = (sides.oppSide === curSide) ? opp : me;
        var otherCard = curCard === opp ? me : opp;
        if (remain != null) {
          curCard.clockTime.textContent = fmtSec(remain);
          curCard.clockTime.classList.toggle('is-low', remain <= 10);
          var pct = Math.max(0, Math.min(100, Math.round((remain / Math.max(1, Number(state.turnTimeoutSec) || 30)) * 100)));
          curCard.barFill.style.width = pct + '%';
          curCard.barFill.classList.toggle('is-low', remain <= 10);
          otherCard.clockTime.textContent = '--:--';
          otherCard.clockTime.classList.remove('is-low');
          otherCard.barFill.style.width = '0%';
          otherCard.barFill.classList.remove('is-low');
        } else {
          opp.clockTime.textContent = '00:00'; me.clockTime.textContent = '00:00';
          opp.barFill.style.width = '0%'; me.barFill.style.width = '0%';
          opp.clockTime.classList.remove('is-low'); me.clockTime.classList.remove('is-low');
        }
        opp.clockTotal.textContent = '总用时 ' + fmtMs(elapsedFor(sides.oppSide));
        me.clockTotal.textContent = '总用时 ' + fmtMs(elapsedFor(sides.meSide));
        miniOpp.textContent = playerNameForSide(sides.oppSide);
        miniMe.textContent = playerNameForSide(sides.meSide);
        if (unlimited) {
          miniClock.textContent = '不限时';
          miniClock.classList.remove('is-low');
        } else {
          miniClock.textContent = remain != null ? fmtSec(remain) : '00:00';
          miniClock.classList.toggle('is-low', remain != null && remain <= 10);
        }
      }

      function seqMoveCount() {
        return state && Array.isArray(state.moveHistory) ? state.moveHistory.length : 0;
      }

      function showEvalBar(firstSideWinrate) {
        var pct = Math.max(0, Math.min(100, firstSideWinrate));
        var firstRounded = Math.round(pct);
        var secondRounded = 100 - firstRounded;
        var firstLabel = game === 'xiangqi' ? '红' : '黑';
        var secondLabel = game === 'xiangqi' ? '黑' : '白';
        statusCard.evalWrap.classList.toggle('is-red-first', game === 'xiangqi');
        statusCard.evalFill.style.width = pct + '%';
        statusCard.evalText.textContent = 'AI 评估 · ' + firstLabel + ' ' + firstRounded + '% / ' + secondLabel + ' ' + secondRounded + '%';
        statusCard.evalWrap.classList.remove('hidden');
        statusCard.evalWrap.setAttribute('aria-hidden', 'false');
        if (miniEval) {
          miniEval.textContent = 'AI 评估：' + firstLabel + ' ' + firstRounded + '%';
          miniEval.classList.remove('hidden');
        }
      }

      function hideEvalBar() {
        statusCard.evalWrap.classList.add('hidden');
        statusCard.evalWrap.setAttribute('aria-hidden', 'true');
        statusCard.evalText.textContent = '';
        statusCard.evalFill.style.width = '0%';
        if (miniEval) {
          miniEval.textContent = '';
          miniEval.classList.add('hidden');
        }
      }

      function updateEval(firstSideWinrate, visible) {
        if (destroyed || !statusCard || !statusCard.evalWrap) return;
        var ok = visible === true && typeof firstSideWinrate === 'number' && Number.isFinite(firstSideWinrate);
        if (!ok) {
          hintEvalMoveCount = null;
          hintEvalStateRef = null;
          hideEvalBar();
          return;
        }
        hintEvalMoveCount = state ? seqMoveCount() : null;
        hintEvalStateRef = state || null;
        showEvalBar(firstSideWinrate);
      }

      function playerNameForSide(side) {
        var p = findPlayer(side);
        return p && p.name ? String(p.name) : '等待中…';
      }

      function defaultSideOrder() {
        // 观战者默认 黑/红 在下（meSide=先手），白/黑 在上；执色取 mySide
        var first = game === 'xiangqi' ? 'red' : 'black';
        var second = game === 'xiangqi' ? 'black' : 'white';
        if (meta.isSpectator || !meta.mySide) return { meSide: first, oppSide: second };
        return { meSide: meta.mySide, oppSide: meta.mySide === first ? second : first };
      }

      function findPlayer(side) {
        var players = state && Array.isArray(state.players) ? state.players : null;
        if (!players) return null;
        for (var i = 0; i < players.length; i++) {
          var p = players[i];
          if (!p) continue;
          if (game === 'xiangqi') {
            var pos = p.position === 'red' ? 'red' : 'black';
            if (pos === side) return p;
          } else {
            if (sideOf(game, p.position === 'black' ? 'black' : 'white') === side) return p;
          }
        }
        return null;
      }

      function applyCard(card, side, curSide) {
        var p = findPlayer(side);
        var name = p && p.name ? String(p.name) : ('等待中…');
        card.name.textContent = name;
        card.badge.textContent = sideLabel(game, side);
        card.badge.className = 'bp-side-badge ' + sideColorClass(side);
        card.badge.title = '执' + sideLabel(game, side);
        var isBot = !!(p && (p.isBot || p.is_bot));
        card.aiTag.classList.toggle('hidden', !isBot);
        card.root.classList.toggle('is-turn', !state.winner && side === curSide);
        card.root.classList.toggle('is-me', side === (meta.sideOrder || defaultSideOrder()).meSide);
        card.root.classList.toggle('is-opp', side !== (meta.sideOrder || defaultSideOrder()).meSide);
        card.root.dataset.side = side;
      }

      /* ---------- 局势卡 ---------- */
      function renderStatus() {
        clear(statusCard.rows);
        if (!state) return;
        var hist = Array.isArray(state.moveHistory) ? state.moveHistory : [];
        var handCount = hist.length;
        var spect = Number(meta.spectatorCount ?? state.spectatorCount) || 0;
        addRow('第 ' + handCount + ' 手');
        addRow('观战 ' + spect + ' 人');
        if (game === 'go') {
          var caps = state.captures || { 1: 0, 2: 0 };
          addRow('黑提子 ' + (Number(caps[1] ?? caps.black) || 0) + ' · 白提子 ' + (Number(caps[2] ?? caps.white) || 0));
        } else if (game === 'xiangqi') {
          var eaten = formatCaptures('xiangqi', hist);
          var row = el('div', 'bp-eaten-row');
          row.appendChild(buildChips('红吃', eaten.red));
          row.appendChild(buildChips('黑吃', eaten.black));
          statusCard.rows.appendChild(row);
        } else {
          var blackCount = 0, whiteCount = 0;
          for (var i = 0; i < hist.length; i++) { if (hist[i] && (hist[i].color === 1 || hist[i].color === 'black')) blackCount++; else whiteCount++; }
          addRow('黑（先手）' + blackCount + ' 子 · 白（后手）' + whiteCount + ' 子');
        }
        miniInfo.textContent = '第 ' + handCount + ' 手' + (game === 'go' ? ' · 提子 ' + ((Number((state.captures && (state.captures[1] ?? state.captures.black))) || 0) + (Number((state.captures && (state.captures[2] ?? state.captures.white))) || 0)) : '');
      }

      function addRow(text) {
        statusCard.rows.appendChild(el('div', 'bp-status-row', text));
      }

      function buildChips(label, list) {
        var wrap = el('div', 'bp-eaten-group');
        wrap.appendChild(el('span', 'bp-eaten-label', label + '：'));
        if (!list || list.length === 0) wrap.appendChild(el('span', 'bp-eaten-none', '—'));
        else list.forEach(function (ch) { wrap.appendChild(el('span', 'bp-eaten-chip', ch)); });
        return wrap;
      }

      /* ---------- 棋谱流 ---------- */
      function renderRecord() {
        var list = recordSection.list;
        clear(list);
        var hist = state && Array.isArray(state.moveHistory) ? state.moveHistory : [];
        if (hist.length === 0) {
          list.appendChild(el('div', 'bp-move-empty', '暂无着法'));
          return;
        }
        for (var i = 0; i < hist.length; i += 2) {
          var row = el('div', 'bp-move-row');
          row.appendChild(el('span', 'bp-move-no', (i / 2 + 1) + '.'));
          for (var j = 0; j < 2 && i + j < hist.length; j++) {
            var idx = i + j;
            var mv = hist[idx];
            var side = sideOf(game, mv && mv.color);
            var cell = el('button', 'bp-move-cell ' + sideColorClass(side) + (idx === previewIdx ? ' is-active' : ''));
            cell.type = 'button';
            cell.appendChild(el('span', 'bp-move-side', sideLabel(game, side)));
            var txt = formatMove(game, mv);
            cell.appendChild(el('span', 'bp-move-text', txt));
            (function (mi, cellEl) {
              cellEl.addEventListener('mouseenter', function () { previewIdx = mi; try { onPreviewMove(hist[mi], mi); } catch (_) {} cellEl.classList.add('is-active'); });
              cellEl.addEventListener('mouseleave', function () { previewIdx = -1; try { onPreviewMove(null, -1); } catch (_) {} cellEl.classList.remove('is-active'); });
              cellEl.addEventListener('click', function () { previewIdx = mi; try { onPreviewMove(hist[mi], mi); } catch (_) {} });
            })(idx, cell);
            row.appendChild(cell);
          }
          list.appendChild(row);
        }
        list.scrollTop = list.scrollHeight;
      }

      /* ---------- 聊天 ---------- */
      function updateChatMuteUI() {
        chatSection.muteBtn.textContent = muted ? '🔔 开启' : '🔇 屏蔽';
        chatSection.mutedNote.classList.toggle('hidden', !muted);
        chatSection.list.classList.toggle('is-muted', muted);
      }

      function renderChat() {
        var list = chatSection.list;
        clear(list);
        chatList.forEach(function (entry) {
          var row = el('div', 'bp-chat-msg');
          var head = el('div', 'bp-chat-msg-head');
          head.appendChild(el('span', 'bp-chat-msg-name', (entry && entry.playerName) ? String(entry.playerName) : '匿名'));
          if (entry && entry.role === 'spectator') head.appendChild(el('span', 'bp-chat-msg-tag', '观战'));
          head.appendChild(el('span', 'bp-chat-msg-time', fmtTime(entry && entry.ts)));
          row.appendChild(head);
          row.appendChild(el('div', 'bp-chat-msg-text', (entry && entry.message) ? String(entry.message) : ''));
          list.appendChild(row);
        });
        list.scrollTop = list.scrollHeight;
      }

      function sendChat(raw) {
        var text = String(raw || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, CHAT_MAX_LEN);
        if (!text) return;
        var now = nowMs();
        if (now - lastSendAt < SEND_COOLDOWN_MS) return;
        lastSendAt = now;
        try { onSendChat(text); } catch (_) {}
        chatSection.input.value = '';
      }

      /* ---------- 对外方法 ---------- */
      function updateState(gameState, newMeta) {
        if (destroyed) return;
        state = gameState || null;
        if (newMeta && typeof newMeta === 'object') {
          if ('mySide' in newMeta) meta.mySide = newMeta.mySide != null ? sideOf(game, newMeta.mySide) : null;
          if ('isSpectator' in newMeta) meta.isSpectator = Boolean(newMeta.isSpectator);
        }
        if (newMeta && newMeta.spectatorCount != null) {
          meta.spectatorCount = Number(newMeta.spectatorCount) || 0;
        } else if (state && state.spectatorCount != null) {
          meta.spectatorCount = Number(state.spectatorCount) || 0;
        }
        meta.sideOrder = defaultSideOrder();
        tickLastSec = null;
        if (state && state !== lastChatState) {
          lastChatState = state;
          if (Array.isArray(state.chatHistory) && state.chatHistory.length > 0) setChatHistory(state.chatHistory);
        }
        var hasBot = !!(state && Array.isArray(state.players) && state.players.some(function (p) { return p && (p.isBot || p.is_bot); }));
        var moveCount = seqMoveCount();
        if (!state || state.winner) {
          hintEvalMoveCount = null;
          hintEvalStateRef = null;
          hideEvalBar();
        } else {
          if (hintEvalMoveCount !== null && (hintEvalMoveCount !== moveCount || (hintEvalMoveCount === 0 && hintEvalStateRef !== state))) {
            hintEvalMoveCount = null;
            hintEvalStateRef = null;
          }
          if (hintEvalMoveCount === null) {
            var lastEval = state && state.lastEval;
            var hasResidentEval = !!(lastEval && typeof lastEval.firstSideWinrate === 'number' && Number.isFinite(lastEval.firstSideWinrate));
            if ((meta.isSpectator || hasBot) && hasResidentEval) {
              showEvalBar(lastEval.firstSideWinrate);
            } else {
              hideEvalBar();
            }
          }
        }
        renderClocks();
        renderStatus();
        renderRecord();
      }

      function setChatHistory(list) {
        if (destroyed) return;
        chatList = (Array.isArray(list) ? list : []).filter(function (x) { return x && typeof x === 'object'; }).slice(-30);
        renderChat();
      }

      function appendChat(entry) {
        if (destroyed || !entry || typeof entry !== 'object') return;
        chatList.push(entry);
        if (chatList.length > 30) chatList = chatList.slice(-30);
        renderChat();
        if (!muted && !(drawerOpen && drawerTab === 'chat')) {
          chatUnread = true;
          updateDrawerButton();
        }
      }

      function setSpectatorCount(count) {
        if (destroyed) return;
        meta.spectatorCount = Number(count) || 0;
        renderStatus();
      }

      function destroy() {
        destroyed = true;
        if (timerId) { clearInterval(timerId); timerId = null; }
        if (wideQuery) {
          if (wideQuery.removeEventListener) wideQuery.removeEventListener('change', onWideViewportChange);
          else if (wideQuery.removeListener) wideQuery.removeListener(onWideViewportChange);
          wideQuery = null;
        }
        if (drawer.parentNode) drawer.parentNode.removeChild(drawer);
        if (leftEl) clear(leftEl);
        if (rightEl) clear(rightEl);
        if (mobileBarEl) clear(mobileBarEl);
        if (drawerBtnHostEl) clear(drawerBtnHostEl);
      }

      var wideQuery = null;
      if (global.matchMedia) {
        wideQuery = global.matchMedia('(min-width: 1100px)');
        if (wideQuery.addEventListener) wideQuery.addEventListener('change', onWideViewportChange);
        else if (wideQuery.addListener) wideQuery.addListener(onWideViewportChange);
      }
      updateChatMuteUI();
      updateDrawerButton();
      if (global.addEventListener) {
        global.addEventListener('pagehide', destroy);
      }
      timerId = setInterval(tick, 1000);
      renderClocks();

      return {
        updateState: updateState,
        updateEval: updateEval,
        setChatHistory: setChatHistory,
        appendChat: appendChat,
        setSpectatorCount: setSpectatorCount,
        destroy: destroy
      };
    }

    return {
      mount: mount,
      _internal: {
        goCoord: goCoord,
        gomokuCoord: gomokuCoord,
        xqMove: xqMove,
        xqFallback: xqFallback,
        formatMove: formatMove,
        formatCaptures: formatCaptures,
        fmtMs: fmtMs,
        fmtSec: fmtSec
      }
    };
  }

  global.BoardPanels = makePanelsModule();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.BoardPanels;
  }
})(typeof window !== 'undefined' ? window : globalThis);
