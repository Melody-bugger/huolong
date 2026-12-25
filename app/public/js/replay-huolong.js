/**
 * Stage 93 Task 4: 攉龙 4 人复盘视图与 AI 关键手点评 UI（独立模块，保持 replay.js < 100KB）
 * - 支持上帝视角 vs 单人视角切换（单人看闲家时严禁显示 bottomCards）
 * - 支持紧凑 {s,v} 与完整 {suit,value} 牌对象双格式兼容
 * - 中央出牌与进度条（第 X/25 墩、主花色/级牌、闲家得分 XX/120、本墩赢家与得分、上一墩/下一墩/上一手/下一手/自动播放）
 * - 右侧 AI 关键手点评栏（POST /api/huolong/analyze mode: summary | step；处理 401/429/503 与 loading）
 * - 全部动态文本转义防 XSS；仅用 CSS 变量适配 4 主题；375px 移动端可用
 */
(function () {
  'use strict';

  const SUIT_META = {
    spade: { sym: '♠', name: '黑桃', cls: 'suit-black' },
    heart: { sym: '♥', name: '红心', cls: 'suit-red' },
    diamond: { sym: '♦', name: '方块', cls: 'suit-red' },
    club: { sym: '♣', name: '梅花', cls: 'suit-black' },
    joker: { sym: '★', name: '王', cls: 'suit-joker' },
    nt: { sym: '无', name: '无主', cls: 'suit-joker' }
  };

  const GRADE_META = {
    good: { text: '最优/好手', cls: 'hl-grade-good' },
    inaccuracy: { text: '可优化', cls: 'hl-grade-inaccuracy' },
    mistake: { text: '失误', cls: 'hl-grade-mistake' },
    blunder: { text: '大漏', cls: 'hl-grade-blunder' }
  };

  const state = {
    replayId: 0,
    match: null,
    replay: null,
    players: [],
    bankerSeat: 0,
    trumpSuit: '',
    trumpRank: '',
    bottomCards: [],
    initialHands: [[], [], [], []],
    tricks: [],
    flatSteps: [],
    stepIdx: 0,
    viewMode: 'god', // 'god' | 'single'
    viewSeat: 0,
    aiSeat: 0,
    autoTimer: null,
    autoSpeedMs: 900,
    loadingSummary: false,
    loadingStep: false,
    summaryData: null,
    summaryError: '',
    stepReview: null,
    stepError: ''
  };

  let styleInjected = false;
  let rootEl = null;

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normCard(c) {
    if (!c || typeof c !== 'object') return null;
    const suit = c.suit || c.s || '';
    const value = String(c.value || c.v || '');
    let jokerType = c.jokerType || '';
    if (!jokerType) {
      if (value === 'BJ' || value === 'big_joker' || value === 'BigJoker') jokerType = 'big';
      else if (value === 'SJ' || value === 'small_joker' || value === 'SmallJoker') jokerType = 'small';
    }
    return {
      id: c.id != null ? String(c.id) : '',
      suit: jokerType ? 'joker' : String(suit).toLowerCase(),
      value: jokerType === 'big' ? 'BJ' : (jokerType === 'small' ? 'SJ' : value),
      jokerType
    };
  }

  function cardKey(c) {
    const n = normCard(c);
    if (!n) return '';
    if (n.jokerType === 'big' || n.value === 'BJ') return 'J|BJ';
    if (n.jokerType === 'small' || n.value === 'SJ') return 'J|SJ';
    return n.suit + '|' + n.value;
  }

  function cardLabel(c) {
    const n = normCard(c);
    if (!n) return '';
    if (n.jokerType === 'big' || n.value === 'BJ') return '大王';
    if (n.jokerType === 'small' || n.value === 'SJ') return '小王';
    const sm = SUIT_META[n.suit];
    return (sm ? sm.sym : '') + n.value;
  }

  function renderCardChip(rawCard) {
    const n = normCard(rawCard);
    if (!n) return '';
    const isBig = n.jokerType === 'big' || n.value === 'BJ';
    const isSmall = n.jokerType === 'small' || n.value === 'SJ';
    if (isBig) return '<span class="hl-card hl-card-bj">大王</span>';
    if (isSmall) return '<span class="hl-card hl-card-sj">小王</span>';
    const sm = SUIT_META[n.suit] || { sym: '', cls: 'suit-black' };
    const isTrump = (state.trumpSuit && n.suit === String(state.trumpSuit).toLowerCase()) ||
      (state.trumpRank && n.value === String(state.trumpRank));
    return '<span class="hl-card ' + sm.cls + (isTrump ? ' is-trump' : '') + '">' +
      esc(sm.sym) + esc(n.value) + '</span>';
  }

  function renderCardsInline(cards) {
    if (!Array.isArray(cards) || !cards.length) return '<span class="hl-dim">无</span>';
    return cards.map(renderCardChip).join('');
  }

  function playerName(seat) {
    const found = state.players.find((p) => Number(p.seat) === Number(seat));
    if (found && found.name) return (found.isBot ? '🤖 ' : '') + found.name;
    return '座位' + (Number(seat) + 1);
  }

  function trumpLabel() {
    const s = String(state.trumpSuit || '').toLowerCase();
    const sm = SUIT_META[s];
    const suitTxt = sm ? (sm.sym + sm.name) : (state.trumpSuit || '未定');
    const rankTxt = state.trumpRank ? ('打 ' + state.trumpRank) : '';
    return [suitTxt, rankTxt].filter(Boolean).join(' · ');
  }

  function injectStyles() {
    if (styleInjected || typeof document === 'undefined') return;
    styleInjected = true;
    const style = document.createElement('style');
    style.id = 'replayHuolongStyle';
    style.textContent = [
      '.hl-replay-shell{width:100%;display:grid;grid-template-columns:minmax(0,1fr) 310px;gap:12px;align-items:start;box-sizing:border-box;}',
      '.hl-main-col,.hl-ai-col{display:flex;flex-direction:column;gap:10px;min-width:0;}',
      '.hl-panel{background:var(--surface-subtle,rgba(128,128,128,0.08));border:1px solid var(--panel-border,rgba(200,168,75,0.35));border-radius:12px;padding:10px 12px;box-sizing:border-box;color:var(--panel-text,inherit);}',
      '.hl-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:12px;}',
      '.hl-progress-stats{display:flex;flex-wrap:wrap;gap:8px 14px;font-size:12px;color:var(--panel-text,inherit);}',
      '.hl-progress-stats b{color:var(--panel-title,var(--accent-strong));}',
      '.hl-view-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px;}',
      '.hl-select{padding:4px 8px;border-radius:6px;border:1px solid var(--panel-btn-border,var(--panel-border));background:var(--panel-field-bg,var(--panel-bg));color:var(--panel-text,inherit);font-size:12px;font-family:inherit;}',
      '.hl-seats-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;}',
      '.hl-seat-box{border:1px solid var(--panel-divider,var(--panel-border));border-radius:10px;padding:8px;background:var(--panel-bg,transparent);min-width:0;}',
      '.hl-seat-box.is-actor{border-color:var(--accent-strong,var(--panel-title));box-shadow:0 0 0 1px var(--accent-strong,var(--panel-title));}',
      '.hl-seat-box.is-banker .hl-seat-name::after{content:" 庄";display:inline-block;margin-left:4px;padding:0 5px;border-radius:999px;font-size:10px;background:var(--panel-btn-bg);color:var(--panel-title);border:1px solid var(--panel-btn-border);}',
      '.hl-seat-head{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;font-size:12px;}',
      '.hl-seat-name{font-weight:700;color:var(--panel-title,var(--panel-text));overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.hl-dim{color:var(--panel-dim,inherit);opacity:0.78;font-size:12px;}',
      '.hl-cards-wrap{display:flex;flex-wrap:wrap;gap:3px;min-height:24px;}',
      '.hl-card{display:inline-flex;align-items:center;justify-content:center;padding:2px 5px;border-radius:4px;font-size:11px;font-weight:700;line-height:1.2;border:1px solid var(--panel-border,rgba(128,128,128,0.4));background:var(--panel-field-bg,rgba(255,255,255,0.08));color:var(--panel-text,inherit);white-space:nowrap;}',
      '.hl-card.suit-red,.hl-card.hl-card-bj{color:var(--score-neg,var(--accent-strong));}',
      '.hl-card.hl-card-sj{color:var(--score-pos,var(--panel-title));}',
      '.hl-card.is-trump{border-color:var(--accent-strong,var(--panel-title));box-shadow:inset 0 0 0 1px var(--accent-strong,var(--panel-title));}',
      '.hl-trick-stage{display:flex;flex-direction:column;gap:8px;}',
      '.hl-trick-plays{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:6px;}',
      '.hl-play-slot{padding:6px 8px;border-radius:8px;border:1px dashed var(--panel-divider,var(--panel-border));background:var(--panel-bg,transparent);font-size:12px;}',
      '.hl-play-slot.is-current{border-style:solid;border-color:var(--accent-strong,var(--panel-title));}',
      '.hl-play-slot.is-winner{background:var(--panel-btn-bg,rgba(200,168,75,0.12));}',
      '.hl-ctrl-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:6px;}',
      '.hl-slider-row{display:flex;align-items:center;gap:10px;}',
      '.hl-slider-row input[type=range]{flex:1;min-width:0;}',
      '.hl-ai-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;}',
      '.hl-ai-title{font-size:14px;font-weight:700;color:var(--panel-title,inherit);}',
      '.hl-ai-actions{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;}',
      '.hl-ai-card{border:1px solid var(--panel-divider,var(--panel-border));border-radius:8px;padding:8px;margin-top:6px;background:var(--panel-bg,transparent);font-size:12px;line-height:1.5;cursor:pointer;}',
      '.hl-ai-card:hover{border-color:var(--accent-strong,var(--panel-title));}',
      '.hl-ai-card.is-static{cursor:default;}',
      '.hl-ai-err{color:var(--score-neg,var(--panel-title));font-size:12px;padding:6px 8px;border:1px solid var(--score-neg,var(--panel-border));border-radius:6px;margin-top:6px;}',
      '.hl-grade{display:inline-block;padding:1px 6px;border-radius:999px;font-size:11px;font-weight:700;margin-right:6px;border:1px solid currentColor;}',
      '.hl-grade-good{color:var(--score-pos,var(--panel-title));}',
      '.hl-grade-inaccuracy{color:var(--accent-strong,var(--panel-title));}',
      '.hl-grade-mistake,.hl-grade-blunder{color:var(--score-neg,var(--panel-title));}',
      '.hl-bottom-box{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12px;}',
      '@media (max-width:780px){.hl-replay-shell{grid-template-columns:1fr;}.hl-seats-grid{grid-template-columns:1fr;}}'
    ].join('\n');
    document.head.appendChild(style);
  }

  function removeCards(list, toRemove) {
    const out = list.slice();
    for (let i = 0; i < toRemove.length; i++) {
      const rem = normCard(toRemove[i]);
      if (!rem) continue;
      let idx = -1;
      if (rem.id) idx = out.findIndex((c) => c && c.id === rem.id);
      if (idx < 0) {
        const k = cardKey(rem);
        idx = out.findIndex((c) => c && cardKey(c) === k);
      }
      if (idx >= 0) out.splice(idx, 1);
    }
    return out;
  }

  function detectDefaultSeat() {
    let username = '';
    try {
      const u = typeof getSiteUser === 'function' ? getSiteUser() : null;
      if (u && u.username) username = String(u.username);
    } catch (_) {}
    if (username) {
      const match = state.players.find((p) => String(p.name || '') === username);
      if (match) return Number(match.seat) || 0;
    }
    return 0;
  }

  function buildFlatSteps() {
    const steps = [{ trickIndex: -1, playIndex: -1, label: '初始发牌' }];
    for (let ti = 0; ti < state.tricks.length; ti++) {
      const trick = state.tricks[ti];
      const plays = trick && Array.isArray(trick.plays) ? trick.plays : [];
      for (let pi = 0; pi < plays.length; pi++) {
        steps.push({ trickIndex: ti, playIndex: pi, seat: Number(plays[pi].seat) || 0 });
      }
    }
    state.flatSteps = steps;
  }

  function computePositionAtStep(stepIdx) {
    const hands = state.initialHands.map((h) => h.slice());
    const step = state.flatSteps[stepIdx] || state.flatSteps[0];
    let idleScore = 0;
    let activeTrick = null;
    let activeTrickDone = false;
    let currentPlays = [];
    let activeSeat = -1;

    if (step && step.trickIndex >= 0) {
      for (let ti = 0; ti <= step.trickIndex; ti++) {
        const t = state.tricks[ti];
        if (!t || !Array.isArray(t.plays)) continue;
        const limit = ti < step.trickIndex ? t.plays.length : (step.playIndex + 1);
        const sliced = t.plays.slice(0, limit);
        for (let pi = 0; pi < sliced.length; pi++) {
          const p = sliced[pi];
          const s = Number(p.seat);
          if (s >= 0 && s < 4) hands[s] = removeCards(hands[s], p.cards || []);
        }
        if (ti < step.trickIndex) {
          if (Number.isFinite(Number(t.idleScoreAfter))) idleScore = Number(t.idleScoreAfter);
        } else {
          activeTrick = t;
          currentPlays = sliced;
          activeTrickDone = limit >= t.plays.length;
          if (activeTrickDone && Number.isFinite(Number(t.idleScoreAfter))) {
            idleScore = Number(t.idleScoreAfter);
          }
          const lastPlay = sliced[sliced.length - 1];
          activeSeat = lastPlay ? Number(lastPlay.seat) : -1;
        }
      }
    }
    return { step, hands, idleScore, activeTrick, activeTrickDone, currentPlays, activeSeat };
  }

  function stopAutoPlay() {
    if (state.autoTimer) {
      clearInterval(state.autoTimer);
      state.autoTimer = null;
    }
  }

  function toggleAutoPlay() {
    if (state.autoTimer) {
      stopAutoPlay();
      render();
      return;
    }
    if (state.stepIdx >= state.flatSteps.length - 1) state.stepIdx = 0;
    state.autoTimer = setInterval(() => {
      if (state.stepIdx >= state.flatSteps.length - 1) {
        stopAutoPlay();
        render();
        return;
      }
      state.stepIdx += 1;
      state.stepReview = null;
      state.stepError = '';
      render();
    }, state.autoSpeedMs);
    render();
  }

  function jumpToStep(idx) {
    stopAutoPlay();
    state.stepIdx = Math.max(0, Math.min(state.flatSteps.length - 1, idx));
    state.stepReview = null;
    state.stepError = '';
    render();
  }

  function jumpToTrickPlay(trickIndex, playIndex) {
    const idx = state.flatSteps.findIndex((s) => s.trickIndex === trickIndex && s.playIndex === playIndex);
    if (idx >= 0) jumpToStep(idx);
  }

  function jumpTrick(delta) {
    const cur = state.flatSteps[state.stepIdx];
    const curTi = cur ? cur.trickIndex : -1;
    const targetTi = curTi + delta;
    if (targetTi < 0) {
      jumpToStep(0);
      return;
    }
    if (targetTi >= state.tricks.length) {
      jumpToStep(state.flatSteps.length - 1);
      return;
    }
    const idx = state.flatSteps.findIndex((s) => s.trickIndex === targetTi && s.playIndex === 0);
    if (idx >= 0) jumpToStep(idx);
  }

  function mapAnalyzeError(status, data) {
    if (status === 401) return '请先登录后再使用 AI 点评分析。';
    if (status === 429) return '分析请求过于频繁（限流 500ms），请稍后再试。';
    if (status === 503) return 'AI 点评服务暂未就绪，请稍后再试。';
    if (data && data.message) return String(data.message);
    return '分析失败（HTTP ' + status + '）';
  }

  async function runAnalyzeSummary() {
    if (state.loadingSummary || !state.replayId) return;
    state.loadingSummary = true;
    state.summaryError = '';
    render();
    try {
      const fetchFn = typeof authFetch === 'function' ? authFetch : fetch;
      const res = await fetchFn('/api/huolong/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          replayId: Number(state.replayId),
          mode: 'summary',
          seat: Number(state.aiSeat)
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data || !data.ok) {
        state.summaryError = mapAnalyzeError(res.status, data);
      } else {
        state.summaryData = data;
      }
    } catch (_) {
      state.summaryError = '网络错误，AI 点评扫描失败。';
    } finally {
      state.loadingSummary = false;
      render();
    }
  }

  async function runAnalyzeStep() {
    if (state.loadingStep || !state.replayId) return;
    const cur = state.flatSteps[state.stepIdx];
    if (!cur || cur.trickIndex < 0 || cur.playIndex < 0) {
      state.stepError = '请先切换到具体一手出牌（第 1 墩第 1 手及以后）。';
      render();
      return;
    }
    state.loadingStep = true;
    state.stepError = '';
    state.stepReview = null;
    render();
    try {
      const fetchFn = typeof authFetch === 'function' ? authFetch : fetch;
      const res = await fetchFn('/api/huolong/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          replayId: Number(state.replayId),
          mode: 'step',
          seat: Number(cur.seat),
          trickIndex: Number(cur.trickIndex),
          playIndex: Number(cur.playIndex)
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data || !data.ok) {
        state.stepError = mapAnalyzeError(res.status, data);
      } else {
        state.stepReview = { ...data, trickIndex: cur.trickIndex, playIndex: cur.playIndex, seat: cur.seat };
      }
    } catch (_) {
      state.stepError = '网络错误，单手分析失败。';
    } finally {
      state.loadingStep = false;
      render();
    }
  }

  function renderGradeBadge(grade) {
    const gm = GRADE_META[grade] || { text: String(grade || '评'), cls: 'hl-grade-inaccuracy' };
    return '<span class="hl-grade ' + gm.cls + '">' + esc(gm.text) + '</span>';
  }

  function renderBottomHtml() {
    // 严格防作弊：单人视角看闲家时严禁显示 bottomCards
    const isSingleIdle = state.viewMode === 'single' && Number(state.viewSeat) !== Number(state.bankerSeat);
    if (isSingleIdle) {
      return '<div class="hl-bottom-box"><b>底牌：</b><span class="hl-dim">单人闲家视角已隐藏底牌</span></div>';
    }
    return '<div class="hl-bottom-box"><b>底牌（庄家：' + esc(playerName(state.bankerSeat)) + '）：</b>' +
      renderCardsInline(state.bottomCards) + '</div>';
  }

  function renderSeatsHtml(pos) {
    const html = [];
    for (let s = 0; s < 4; s++) {
      const isBanker = s === state.bankerSeat;
      const isActor = s === pos.activeSeat;
      const visible = state.viewMode === 'god' || s === Number(state.viewSeat);
      const hand = pos.hands[s] || [];
      html.push(
        '<div class="hl-seat-box' + (isBanker ? ' is-banker' : '') + (isActor ? ' is-actor' : '') + '" data-seat="' + s + '">' +
          '<div class="hl-seat-head">' +
            '<span class="hl-seat-name">' + esc(playerName(s)) + '</span>' +
            '<span class="hl-dim">剩 ' + hand.length + ' 张</span>' +
          '</div>' +
          '<div class="hl-cards-wrap">' +
            (visible ? renderCardsInline(hand) : '<span class="hl-dim">（已隐藏）</span>') +
          '</div>' +
        '</div>'
      );
    }
    return html.join('');
  }

  function renderTrickStageHtml(pos) {
    const step = pos.step;
    if (!step || step.trickIndex < 0) {
      return '<div class="hl-dim" style="text-align:center;padding:12px 0;">初始发牌状态，点击「下一手」或「播放」开始回放。</div>';
    }
    const trick = pos.activeTrick;
    const slots = [];
    for (let i = 0; i < pos.currentPlays.length; i++) {
      const p = pos.currentPlays[i];
      const isLast = i === pos.currentPlays.length - 1;
      const isWin = pos.activeTrickDone && trick && Number(trick.winner) === Number(p.seat);
      slots.push(
        '<div class="hl-play-slot' + (isLast ? ' is-current' : '') + (isWin ? ' is-winner' : '') + '">' +
          '<div><b>' + esc(playerName(p.seat)) + '</b>' + (isWin ? ' · <span class="hl-grade hl-grade-good">赢墩</span>' : '') + '</div>' +
          '<div class="hl-cards-wrap" style="margin-top:4px;">' + renderCardsInline(p.cards || []) + '</div>' +
        '</div>'
      );
    }
    const summaryLine = (pos.activeTrickDone && trick)
      ? ('本墩赢家：<b>' + esc(playerName(trick.winner)) + '</b> · 本墩得分：<b>' + Number(trick.trickPoints || 0) + '</b>')
      : ('当前领出：' + esc(playerName(trick ? trick.leader : 0)));
    return '<div class="hl-trick-stage">' +
      '<div class="hl-dim">' + summaryLine + '</div>' +
      '<div class="hl-trick-plays">' + slots.join('') + '</div>' +
    '</div>';
  }

  function renderAiPanelHtml(pos) {
    const seatOpts = [0, 1, 2, 3].map((s) =>
      '<option value="' + s + '"' + (s === Number(state.aiSeat) ? ' selected' : '') + '>' + esc(playerName(s)) + (s === state.bankerSeat ? '（庄）' : '') + '</option>'
    ).join('');

    let stepHtml = '';
    if (state.loadingStep) {
      stepHtml = '<div class="hl-dim">正在分析当前手...</div>';
    } else if (state.stepError) {
      stepHtml = '<div class="hl-ai-err">' + esc(state.stepError) + '</div>';
    } else if (state.stepReview) {
      const sr = state.stepReview;
      stepHtml = '<div class="hl-ai-card is-static">' +
        '<div>' + renderGradeBadge(sr.grade) + '第 ' + (sr.trickIndex + 1) + ' 墩第 ' + (sr.playIndex + 1) + ' 手 · ' + esc(playerName(sr.seat)) + ' · Δ=' + Number(sr.delta || 0).toFixed(1) + '</div>' +
        '<div><b>标签：</b>' + esc(sr.tag || sr.reason || '-') + '</div>' +
        '<div><b>实际：</b>' + renderCardsInline(sr.actualCards || []) + '</div>' +
        '<div><b>推荐：</b>' + renderCardsInline(sr.bestCards || []) + '</div>' +
      '</div>';
    }

    let summaryHtml = '';
    if (state.loadingSummary) {
      summaryHtml = '<div class="hl-dim" style="margin-top:6px;">正在扫描本局关键手...</div>';
    } else if (state.summaryError) {
      summaryHtml = '<div class="hl-ai-err">' + esc(state.summaryError) + '</div>';
    } else if (state.summaryData) {
      const sd = state.summaryData;
      const list = Array.isArray(sd.keyMoments) ? sd.keyMoments.slice(0, 5) : [];
      summaryHtml = '<div class="hl-dim" style="margin-top:6px;">总出牌 ' + Number(sd.totalMoves || 0) +
        ' · 大漏 ' + Number(sd.blunders || 0) + ' · 失误 ' + Number(sd.mistakes || 0) + '</div>';
      if (!list.length) {
        summaryHtml += '<div class="hl-dim" style="margin-top:6px;">未发现明显失误或转折手。</div>';
      } else {
        summaryHtml += list.map((km, idx) =>
          '<div class="hl-ai-card" data-jump-trick="' + Number(km.trickIndex) + '" data-jump-play="' + Number(km.playIndex) + '" title="点击跳转到该手">' +
            '<div>' + renderGradeBadge(km.grade) + '<b>#' + (idx + 1) + '</b> 第 ' + (Number(km.trickIndex) + 1) + ' 墩第 ' + (Number(km.playIndex) + 1) + ' 手 · Δ=' + Number(km.delta || 0).toFixed(1) + '</div>' +
            '<div>' + esc(km.tag || km.reason || '') + '</div>' +
            '<div>实际：' + renderCardsInline(km.actualCards || []) + ' / 推荐：' + renderCardsInline(km.bestCards || []) + '</div>' +
          '</div>'
        ).join('');
      }
    }

    const canAnalyzeStep = pos.step && pos.step.trickIndex >= 0;
    return '<div class="hl-panel">' +
      '<div class="hl-ai-head"><span class="hl-ai-title">AI 关键手点评</span></div>' +
      '<div class="hl-view-row" style="margin-bottom:8px;">' +
        '<span class="hl-dim">视角座位：</span>' +
        '<select class="hl-select" id="hlAiSeatSel">' + seatOpts + '</select>' +
      '</div>' +
      '<div class="hl-ai-actions">' +
        '<button type="button" class="replay-btn primary replay-btn-sm" id="hlBtnScanSummary"' + (state.loadingSummary ? ' disabled' : '') + '>' + (state.loadingSummary ? '扫描中...' : '扫描本局关键手') + '</button>' +
        '<button type="button" class="replay-btn replay-btn-sm" id="hlBtnAnalyzeStep"' + (state.loadingStep || !canAnalyzeStep ? ' disabled' : '') + '>' + (state.loadingStep ? '分析中...' : '分析当前手') + '</button>' +
      '</div>' +
      stepHtml +
      summaryHtml +
    '</div>';
  }

  function render() {
    if (!rootEl) return;
    const pos = computePositionAtStep(state.stepIdx);
    const totalTricks = state.tricks.length || 25;
    const curTrickNo = pos.step && pos.step.trickIndex >= 0 ? (pos.step.trickIndex + 1) : 0;
    const totalSteps = Math.max(0, state.flatSteps.length - 1);
    const viewOpts = [0, 1, 2, 3].map((s) =>
      '<option value="' + s + '"' + (s === Number(state.viewSeat) ? ' selected' : '') + '>' + esc(playerName(s)) + (s === state.bankerSeat ? '（庄）' : '') + '</option>'
    ).join('');

    rootEl.innerHTML =
      '<div class="hl-replay-shell">' +
        '<div class="hl-main-col">' +
          '<div class="hl-panel hl-toolbar">' +
            '<div class="hl-progress-stats">' +
              '<span><b>第 ' + curTrickNo + '/' + totalTricks + ' 墩</b></span>' +
              '<span>主牌：<b>' + esc(trumpLabel()) + '</b></span>' +
              '<span>闲家得分：<b>' + pos.idleScore + '/120</b></span>' +
            '</div>' +
            '<div class="hl-view-row">' +
              '<button type="button" class="replay-btn replay-btn-sm' + (state.viewMode === 'god' ? ' active' : '') + '" id="hlViewGodBtn">上帝视角</button>' +
              '<button type="button" class="replay-btn replay-btn-sm' + (state.viewMode === 'single' ? ' active' : '') + '" id="hlViewSingleBtn">单人视角</button>' +
              (state.viewMode === 'single' ? '<select class="hl-select" id="hlViewSeatSel">' + viewOpts + '</select>' : '') +
            '</div>' +
          '</div>' +
          '<div class="hl-panel">' + renderBottomHtml() + '</div>' +
          '<div class="hl-panel">' + renderTrickStageHtml(pos) + '</div>' +
          '<div class="hl-seats-grid">' + renderSeatsHtml(pos) + '</div>' +
          '<div class="hl-panel">' +
            '<div class="hl-slider-row">' +
              '<input type="range" id="hlStepSlider" min="0" max="' + totalSteps + '" value="' + state.stepIdx + '" aria-label="攉龙回放进度">' +
              '<span class="hl-dim">' + state.stepIdx + ' / ' + totalSteps + '</span>' +
            '</div>' +
            '<div class="hl-ctrl-row" style="margin-top:8px;">' +
              '<button type="button" class="replay-btn replay-btn-sm" id="hlPrevTrickBtn">⏮ 上一墩</button>' +
              '<button type="button" class="replay-btn replay-btn-sm" id="hlPrevPlayBtn">◀ 上一手</button>' +
              '<button type="button" class="replay-btn primary replay-btn-sm" id="hlAutoPlayBtn">' + (state.autoTimer ? '⏸ 暂停' : '▶ 自动播放') + '</button>' +
              '<button type="button" class="replay-btn replay-btn-sm" id="hlNextPlayBtn">▶ 下一手</button>' +
              '<button type="button" class="replay-btn replay-btn-sm" id="hlNextTrickBtn">⏭ 下一墩</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<aside class="hl-ai-col">' + renderAiPanelHtml(pos) + '</aside>' +
      '</div>';

    bindEvents();
  }

  function bindEvents() {
    if (!rootEl) return;
    const byId = (id) => rootEl.querySelector('#' + id);
    const godBtn = byId('hlViewGodBtn');
    const singleBtn = byId('hlViewSingleBtn');
    const viewSel = byId('hlViewSeatSel');
    const aiSel = byId('hlAiSeatSel');
    const slider = byId('hlStepSlider');
    const prevT = byId('hlPrevTrickBtn');
    const nextT = byId('hlNextTrickBtn');
    const prevP = byId('hlPrevPlayBtn');
    const nextP = byId('hlNextPlayBtn');
    const autoB = byId('hlAutoPlayBtn');
    const scanB = byId('hlBtnScanSummary');
    const stepB = byId('hlBtnAnalyzeStep');

    if (godBtn) godBtn.onclick = () => { state.viewMode = 'god'; render(); };
    if (singleBtn) singleBtn.onclick = () => { state.viewMode = 'single'; render(); };
    if (viewSel) viewSel.onchange = (e) => { state.viewSeat = Number(e.target.value) || 0; render(); };
    if (aiSel) aiSel.onchange = (e) => { state.aiSeat = Number(e.target.value) || 0; state.summaryData = null; state.summaryError = ''; render(); };
    if (slider) slider.oninput = (e) => jumpToStep(Number(e.target.value) || 0);
    if (prevT) prevT.onclick = () => jumpTrick(-1);
    if (nextT) nextT.onclick = () => jumpTrick(1);
    if (prevP) prevP.onclick = () => jumpToStep(state.stepIdx - 1);
    if (nextP) nextP.onclick = () => jumpToStep(state.stepIdx + 1);
    if (autoB) autoB.onclick = toggleAutoPlay;
    if (scanB) scanB.onclick = runAnalyzeSummary;
    if (stepB) stepB.onclick = runAnalyzeStep;

    rootEl.querySelectorAll('[data-jump-trick]').forEach((el) => {
      el.addEventListener('click', () => {
        const ti = Number(el.getAttribute('data-jump-trick'));
        const pi = Number(el.getAttribute('data-jump-play'));
        jumpToTrickPlay(ti, pi);
      });
    });
  }

  function unmount() {
    stopAutoPlay();
    if (rootEl) rootEl.classList.add('hidden');
  }

  function mount(matchData, replayId) {
    injectStyles();
    stopAutoPlay();

    const replay = matchData && matchData.replay && typeof matchData.replay === 'object' ? matchData.replay : null;
    if (!replay || !Array.isArray(replay.initialHands) || !Array.isArray(replay.tricks)) {
      return false;
    }

    const stage = document.querySelector('.replay-stage');
    if (!stage) return false;
    if (!rootEl) {
      rootEl = document.createElement('div');
      rootEl.id = 'replayHuolongRoot';
      stage.appendChild(rootEl);
    }

    state.replayId = Number(replayId || (matchData && matchData.id) || 0);
    state.match = matchData;
    state.replay = replay;
    state.players = Array.isArray(replay.players) && replay.players.length
      ? replay.players
      : (Array.isArray(matchData.players) ? matchData.players : []);
    state.bankerSeat = Number(replay.bankerSeat) || 0;
    state.trumpSuit = replay.trumpSuit || '';
    state.trumpRank = replay.trumpRank || '';
    state.bottomCards = Array.isArray(replay.bottomCards) ? replay.bottomCards.map(normCard).filter(Boolean) : [];
    state.initialHands = [0, 1, 2, 3].map((s) =>
      Array.isArray(replay.initialHands[s]) ? replay.initialHands[s].map(normCard).filter(Boolean) : []
    );
    state.tricks = replay.tricks;
    state.stepIdx = 0;
    state.viewMode = 'god';
    state.viewSeat = detectDefaultSeat();
    state.aiSeat = state.viewSeat;
    state.summaryData = null;
    state.summaryError = '';
    state.stepReview = null;
    state.stepError = '';

    buildFlatSteps();

    // 隐藏三棋画布与控件
    ['replayBoard', 'replayControls', 'replayEvalWrap', 'replayTrialTree', 'replayEmpty', 'replayStepBanner', 'exportRecordBtn', 'printRecordBtn', 'replayBoardStyleHost'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.add('hidden');
    });

    // 更新头部标题与元信息
    const titleEl = document.getElementById('replayTitle');
    if (titleEl) titleEl.textContent = '📼 攉龙牌局复盘 · 房间 #' + String(matchData.roomId ?? '-');
    const metaEl = document.getElementById('replayMeta');
    if (metaEl) {
      const settlement = replay.settlement || {};
      const resTxt = settlement.bankerWin ? '庄家胜' : '闲家胜';
      const names = state.players.map((p) => (p.isBot ? '🤖' : '') + esc(p.name || '')).filter(Boolean).join(' / ');
      metaEl.innerHTML =
        '<span><b>对局：</b>' + (names || '-') + '</span>' +
        '<span><b>结果：</b><span class="replay-winner-text">' + esc(resTxt) + '</span></span>' +
        '<span><b>闲家得分：</b>' + Number(settlement.idleScore || 0) + '/120</span>' +
        '<span><b>总墩数：</b>' + state.tricks.length + ' 墩</span>';
    }

    rootEl.classList.remove('hidden');
    render();
    return true;
  }

  function noteWithHint(gameType, snapshots, idx, evalPoints) {
    const snap = snapshots && snapshots[idx];
    let noteTxt = (snap && snap.note) || '';
    if (idx > 0 && snap && snap.lastMove && typeof describeMoveHint === 'function') {
      const pts = Array.isArray(evalPoints) ? evalPoints : [];
      const pe = pts.find((p) => p.moveCount === idx - 1);
      const ce = pts.find((p) => p.moveCount === idx);
      const isFirst = idx % 2 === 1;
      const hasBoth = !!(pe && ce && typeof pe.firstSideWinrate === 'number' && typeof ce.firstSideWinrate === 'number');
      const prevEval = hasBoth ? (isFirst ? pe.firstSideWinrate : 100 - pe.firstSideWinrate) : null;
      const currEval = hasBoth ? (isFirst ? ce.firstSideWinrate : 100 - ce.firstSideWinrate) : null;
      const h = describeMoveHint({
        gameType,
        boardBefore: snapshots[idx - 1] && snapshots[idx - 1].board,
        boardAfter: snap.board,
        move: snap.lastMove,
        prevEval,
        currEval
      });
      if (h && h.label) noteTxt += ' · ' + h.label + (h.detail ? ' (' + h.detail + ')' : '');
    }
    return noteTxt;
  }

  function printBoard(gameType, matchData, snapshots, canvas, formatDateOnly, replayResultText) {
    if (typeof printChessRecord !== 'function' || !matchData) return;
    const players = (Array.isArray(matchData.players) ? matchData.players : []).map((p) =>
      (typeof p === 'string' ? p : (p && p.name ? String(p.name) : ''))
    ).filter(Boolean);
    const moves = (Array.isArray(snapshots) ? snapshots.slice(1) : []).map((s) => (s && s.note) || '');
    printChessRecord({
      gameType,
      players,
      date: typeof formatDateOnly === 'function' ? formatDateOnly(matchData.endedAt) : '',
      result: typeof replayResultText === 'function' ? replayResultText(matchData) : '',
      moves,
      boardCanvas: canvas
    });
  }

  window.ReplayHuolong = { mount, unmount, noteWithHint, printBoard, _state: state, _normCard: normCard, _computePositionAtStep: computePositionAtStep };
})();
