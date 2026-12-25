/**
 * 独立棋谱复盘回放逻辑（五子棋 15x15 / 围棋 19x19 含提子 / 中国象棋 9x10 含翻转）
 * 阶段 84：接入 BoardVisuals（HiDPI / 4 套棋盘主题 / 坐标刻度 / 象棋花标与 wood·contrast 双风格）+ 纯前端导出棋谱
 */
(function () {
  'use strict';

  const GAME_LABELS = {
    gomoku: '五子棋',
    go: '围棋',
    xiangqi: '中国象棋',
    huolong: '攉龙'
  };

  const XIANGQI_CHARS = {
    1: '俥', 2: '傌', 3: '相', 4: '仕', 5: '帥', 6: '炮', 7: '兵',
    8: '車', 9: '馬', 10: '象', 11: '士', 12: '將', 13: '砲', 14: '卒'
  };
  const GO_COLS = 'ABCDEFGHJKLMNOPQRST';
  const GOMOKU_COLS = 'ABCDEFGHIJKLMNO';
  const CN_NUMS = ['九', '八', '七', '六', '五', '四', '三', '二', '一'];
  const BOARD_GAMES = ['gomoku', 'go', 'xiangqi'];
  const CHART_GAMES = ['go', 'gomoku', 'xiangqi'];
  const TRIAL_GAMES = ['go', 'gomoku', 'xiangqi'];

  let matchData = null;
  let gameType = '';
  let moves = [];
  let snapshots = []; // 预推演每一步快照，切步 O(1) 无卡顿
  let currentStep = 0;
  let playingTimer = null;
  let playSpeedMs = 800;
  let flippedXiangqi = false;
  let fallbackMoveNumberMode = 'none';

  let evalHistory = [];
  let evalPointsCache = null;
  let trialMode = false;
  let trialBaseStep = 0;
  let trialBranch = [];
  let trialDepth = 0;
  let trialBoard = null;
  let trialNumbers = null;
  let trialLastMove = null;
  let trialNextColor = 1;
  let trialSelected = null;

  let canvas = null;
  let ctx = null;
  let blunderSteps = [];
  let aiAnalysisEnabled = false;
  let aiCandidates = [];
  let hoveredCandidate = null;
  let analysisTimer = null;
  let analysisSeq = 0;
  let analysisAbort = null;
  let analysisInFlight = false;
  let lastAnalysisKey = '';

  function esc(str) {
    if (typeof escapeHtml === 'function') return escapeHtml(str);
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function applyUserTheme() {
    if (typeof applySiteTheme === 'function') {
      applySiteTheme();
      return;
    }
    try {
      const u = typeof getSiteUser === 'function' ? getSiteUser() : null;
      const mode = (u && u.theme) ? String(u.theme).toLowerCase() : 'dark';
      const valid = ['dark', 'light', 'eye', 'yellow'].includes(mode) ? mode : 'dark';
      document.documentElement.setAttribute('data-theme', valid);
      if (document.body) document.body.setAttribute('data-theme', valid);
    } catch (_) {}
  }

  function formatDateTime(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function cloneBoard(board) {
    return board.map(row => row.slice());
  }

  function createEmptyBoard(rows, cols) {
    return Array.from({ length: rows }, () => new Array(cols).fill(0));
  }

  // ===================== 阶段 85：胜率曲线纯函数（可单测复用） =====================
  const BAD_MOVE_THRESHOLD = 10;

  function toFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  function normalizeEngineScore(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const type = raw.type === 'cp' || raw.type === 'mate' ? raw.type : null;
    const value = Number(raw.value);
    if (!type || !Number.isFinite(value)) return null;
    return { type, value };
  }

  function normalizeEvalHistory(raw) {
    if (!Array.isArray(raw)) return [];
    const byMove = new Map();
    for (let i = 0; i < raw.length; i++) {
      const entry = raw[i];
      if (!entry || typeof entry !== 'object') continue;
      const winrate = toFiniteNumber(entry.firstSideWinrate);
      if (winrate === null) continue;
      const rawMove = Number(entry.moveCount);
      if (!Number.isFinite(rawMove) || rawMove < 0) continue;
      const moveCount = Math.floor(rawMove);
      byMove.set(moveCount, {
        moveCount,
        firstSideWinrate: Math.max(0, Math.min(100, winrate)),
        scoreLead: toFiniteNumber(entry.scoreLead),
        score: normalizeEngineScore(entry.score)
      });
    }
    return Array.from(byMove.values()).sort((a, b) => a.moveCount - b.moveCount);
  }

  function badMoveThreshold(delta) {
    const d = Number(delta);
    return Number.isFinite(d) && Math.abs(d) >= BAD_MOVE_THRESHOLD;
  }

  function isBadMove(prevWinrate, nextWinrate) {
    const a = toFiniteNumber(prevWinrate);
    const b = toFiniteNumber(nextWinrate);
    if (a === null || b === null) return false;
    return badMoveThreshold(b - a);
  }

  function buildEvalPoints(raw) {
    const list = normalizeEvalHistory(raw);
    const points = [];
    for (let i = 0; i < list.length; i++) {
      const cur = list[i];
      const prev = i > 0 ? list[i - 1] : null;
      const delta = prev ? cur.firstSideWinrate - prev.firstSideWinrate : 0;
      points.push({
        moveCount: cur.moveCount,
        firstSideWinrate: cur.firstSideWinrate,
        scoreLead: cur.scoreLead,
        score: cur.score || null,
        delta,
        bad: prev ? badMoveThreshold(delta) : false
      });
    }
    return points;
  }

  function findBadMoves(raw) {
    return buildEvalPoints(raw).filter((p) => p.bad);
  }

  function stepFromChartClick(clientX, rectLeft, rectWidth, totalMoves) {
    const total = Number(totalMoves);
    const width = Number(rectWidth);
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(width) || width <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (Number(clientX) - Number(rectLeft)) / width));
    return Math.round(ratio * total);
  }

  function formatScoreLeadText(scoreLead) {
    const n = toFiniteNumber(scoreLead);
    if (n === null) return '';
    if (n > 0) return `黑 +${n.toFixed(1)} 目`;
    if (n < 0) return `白 +${Math.abs(n).toFixed(1)} 目`;
    return '黑 0.0 目';
  }

  function extractEvalHistory(match) {
    if (!match || typeof match !== 'object') return [];
    if (match.replay && Array.isArray(match.replay.evalHistory)) return match.replay.evalHistory;
    if (Array.isArray(match.evalHistory)) return match.evalHistory;
    return [];
  }

  // ===================== 阶段 86：复盘持续 AI 分析 / PV 悬停 / 恶手跳转 =====================
  function normalizeGoMoveForAnalyze(raw, idx) {
    if (!raw) return null;
    let color = Number(raw.color ?? (Array.isArray(raw) ? raw[2] : undefined));
    if (color !== 1 && color !== 2) color = idx % 2 === 0 ? 1 : 2;
    const isPass = !!raw.pass
      || (Array.isArray(raw) && (Number(raw[0]) < 0 || Number(raw[1]) < 0))
      || Number(raw.row) < 0 || Number(raw.col) < 0;
    if (isPass) return { row: -1, col: -1, color, pass: true };
    const row = Number(raw.row ?? raw.r ?? (Array.isArray(raw) ? raw[0] : -1));
    const col = Number(raw.col ?? raw.c ?? (Array.isArray(raw) ? raw[1] : -1));
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 18 || col < 0 || col > 18) return null;
    return { row, col, color, pass: false };
  }

  function buildGoAnalyzePayload() {
    if (gameType !== 'go') return null;
    const baseStep = trialMode ? trialBaseStep : currentStep;
    const limit = Math.max(0, Math.min(moves.length, baseStep));
    const merged = [];
    for (let i = 0; i < limit; i++) {
      const mv = normalizeGoMoveForAnalyze(moves[i], i);
      if (mv) merged.push(mv);
    }
    if (trialMode) {
      const depth = Math.max(0, Math.min(trialBranch.length, trialDepth));
      for (let i = 0; i < depth; i++) {
        const m = trialBranch[i];
        if (!m) continue;
        merged.push({
          row: Number(m.row),
          col: Number(m.col),
          color: Number(m.color) === 2 ? 2 : 1,
          pass: false
        });
      }
    }
    const currentColor = merged.length % 2 === 0 ? 1 : 2;
    const key = `${merged.map((m) => `${m.row},${m.col},${m.color},${m.pass ? 1 : 0}`).join('|')}#${currentColor}`;
    return { moves: merged, currentColor, key };
  }

  function normalizeGomokuReplayMove(raw, idx) {
    if (!raw) return null;
    const row = Number(raw.row ?? raw.r ?? (Array.isArray(raw) ? raw[0] : -1));
    const col = Number(raw.col ?? raw.c ?? (Array.isArray(raw) ? raw[1] : -1));
    let color = Number(raw.color ?? (Array.isArray(raw) ? raw[2] : undefined));
    if (color !== 1 && color !== 2) color = idx % 2 === 0 ? 1 : 2;
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 14 || col < 0 || col > 14) return null;
    return { row, col, color };
  }

  function buildGomokuAnalyzePayload() {
    if (gameType !== 'gomoku') return null;
    const baseStep = trialMode ? trialBaseStep : currentStep;
    const limit = Math.max(0, Math.min(moves.length, baseStep));
    const merged = [];
    for (let i = 0; i < limit; i++) {
      const mv = normalizeGomokuReplayMove(moves[i], i);
      if (mv) merged.push(mv);
    }
    if (trialMode) {
      const depth = Math.max(0, Math.min(trialBranch.length, trialDepth));
      for (let i = 0; i < depth; i++) {
        const m = trialBranch[i];
        if (!m) continue;
        const row = Number(m.row);
        const col = Number(m.col);
        if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 14 || col < 0 || col > 14) continue;
        merged.push({ row, col, color: Number(m.color) === 2 ? 2 : 1 });
      }
    }
    const currentColor = merged.length % 2 === 0 ? 1 : 2;
    const key = `${merged.map((m) => `${m.row},${m.col},${m.color}`).join('|')}#${currentColor}`;
    return { url: '/api/gomoku/analyze', body: { moves: merged, currentColor }, key };
  }

  function buildXiangqiAnalyzePayload() {
    if (gameType !== 'xiangqi') return null;
    const snap = currentReplaySnapshot();
    if (!snap || !Array.isArray(snap.board)) return null;
    const board = snap.board.map((row) => Array.isArray(row) ? row.map((v) => Number(v) || 0) : []);
    if (board.length !== 10 || board.some((row) => row.length !== 9)) return null;
    const mc = snap.moveCount != null && Number.isFinite(Number(snap.moveCount))
      ? Number(snap.moveCount)
      : (trialMode ? trialBaseStep + trialDepth : currentStep);
    let currentColor;
    if (trialMode) currentColor = trialNextColor === 2 ? 2 : 1;
    else currentColor = (Number.isFinite(mc) ? mc : currentStep) % 2 === 0 ? 1 : 2;
    const key = `${board.map((row) => row.join(',')).join('|')}#${currentColor}`;
    return { url: '/api/xiangqi/analyze', body: { board, currentColor }, key };
  }

  function buildReplayAnalyzePayload() {
    if (gameType === 'go') {
      const p = buildGoAnalyzePayload();
      if (!p) return null;
      return { url: '/api/go/analyze', body: { moves: p.moves, currentColor: p.currentColor }, key: p.key };
    }
    if (gameType === 'gomoku') return buildGomokuAnalyzePayload();
    if (gameType === 'xiangqi') return buildXiangqiAnalyzePayload();
    return null;
  }

  function updateReplayAiButton() {
    const btn = document.getElementById('btnAiAnalysis');
    if (!btn) return;
    const visible = CHART_GAMES.includes(gameType) && snapshots.length > 0;
    btn.classList.toggle('hidden', !visible);
    btn.textContent = analysisInFlight ? 'AI 分析中...' : (aiAnalysisEnabled ? '关闭 AI 分析' : '开启 AI 分析');
    btn.setAttribute('aria-pressed', aiAnalysisEnabled ? 'true' : 'false');
    btn.classList.toggle('active', aiAnalysisEnabled);
  }

  function clearReplayAnalysisTimer() {
    if (analysisTimer) {
      clearTimeout(analysisTimer);
      analysisTimer = null;
    }
  }

  function abortReplayAnalysisRequest() {
    if (analysisAbort) {
      try { analysisAbort.abort(); } catch (_) {}
      analysisAbort = null;
    }
  }

  function disableReplayAiAnalysis() {
    aiAnalysisEnabled = false;
    clearReplayAnalysisTimer();
    abortReplayAnalysisRequest();
    analysisSeq += 1;
    analysisInFlight = false;
    lastAnalysisKey = '';
    aiCandidates = [];
    hoveredCandidate = null;
    updateReplayAiButton();
    if (snapshots.length && ctx) renderCurrentStep(false, true);
  }

  function enableReplayAiAnalysis() {
    if (!CHART_GAMES.includes(gameType) || !snapshots.length) return;
    aiAnalysisEnabled = true;
    hoveredCandidate = null;
    lastAnalysisKey = '';
    updateReplayAiButton();
    scheduleReplayAnalysis(0);
  }

  function scheduleReplayAnalysis(delayMs) {
    if (!aiAnalysisEnabled || !CHART_GAMES.includes(gameType) || !snapshots.length) return;
    clearReplayAnalysisTimer();
    const wait = Number.isFinite(Number(delayMs)) ? Math.max(0, Number(delayMs)) : 200;
    analysisTimer = setTimeout(() => {
      analysisTimer = null;
      requestReplayAnalysis();
    }, wait);
  }

  function normalizeGomokuPv(rawPv) {
    if (!Array.isArray(rawPv)) return [];
    const out = [];
    for (let i = 0; i < rawPv.length && out.length < 6; i++) {
      const item = rawPv[i];
      if (!item) continue;
      if (typeof item === 'object') {
        const row = Number(item.row);
        const col = Number(item.col);
        if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 14 || col < 0 || col > 14) continue;
        out.push({ row, col, label: typeof item.label === 'string' ? item.label : '' });
      } else if (typeof item === 'string') {
        const m = /^([a-oA-O])(\d{1,2})$/.exec(item.trim());
        if (!m) continue;
        const col = m[1].toLowerCase().charCodeAt(0) - 97;
        const num = parseInt(m[2], 10);
        if (num < 1 || num > 15 || col < 0 || col > 14) continue;
        out.push({ row: 15 - num, col, label: item.toUpperCase() });
      }
    }
    return out;
  }

  function normalizeReplayXiangqiPoint(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const row = Number(raw.row);
    const col = Number(raw.col);
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 9 || col < 0 || col > 8) return null;
    return { row, col };
  }

  function normalizeReplayXiangqiPv(rawPv, fallbackFrom, fallbackTo) {
    const out = [];
    if (Array.isArray(rawPv)) {
      for (let i = 0; i < rawPv.length && out.length < 6; i++) {
        const m = rawPv[i];
        if (!m || typeof m !== 'object') continue;
        const from = normalizeReplayXiangqiPoint(m.from);
        const to = normalizeReplayXiangqiPoint(m.to);
        if (!from || !to) continue;
        out.push({ from, to, uci: typeof m.uci === 'string' ? m.uci : '' });
      }
    }
    if (!out.length && fallbackFrom && fallbackTo) {
      out.push({ from: fallbackFrom, to: fallbackTo, uci: '' });
    }
    return out;
  }

  function normalizeReplayCandidates(data) {
    const raw = data && Array.isArray(data.candidates) ? data.candidates : [];
    if (gameType === 'gomoku') {
      return raw.filter((c) => {
        if (!c) return false;
        const row = Number(c.row);
        const col = Number(c.col);
        return Number.isInteger(row) && Number.isInteger(col) && row >= 0 && row < 15 && col >= 0 && col < 15;
      }).map((c) => ({
        row: Number(c.row),
        col: Number(c.col),
        winratePct: typeof c.winratePct === 'number' && Number.isFinite(c.winratePct) ? c.winratePct : null,
        score: normalizeEngineScore(c.score),
        pv: normalizeGomokuPv(c.pv)
      }));
    }
    if (gameType === 'xiangqi') {
      const out = [];
      for (let i = 0; i < raw.length; i++) {
        const c = raw[i];
        if (!c) continue;
        const from = normalizeReplayXiangqiPoint(c.from);
        const to = normalizeReplayXiangqiPoint(c.to);
        if (!from || !to) continue;
        out.push({
          from,
          to,
          uci: typeof c.uci === 'string' ? c.uci : '',
          winratePct: typeof c.winratePct === 'number' && Number.isFinite(c.winratePct) ? c.winratePct : null,
          score: normalizeEngineScore(c.score),
          pv: normalizeReplayXiangqiPv(c.pv, from, to)
        });
      }
      return out;
    }
    return raw.filter((c) => {
      if (!c) return false;
      const row = Number(c.row);
      const col = Number(c.col);
      return Number.isInteger(row) && Number.isInteger(col) && row >= 0 && row < 19 && col >= 0 && col < 19;
    }).map((c) => ({
      row: Number(c.row),
      col: Number(c.col),
      gtp: typeof c.gtp === 'string' ? c.gtp : '',
      winratePct: typeof c.winratePct === 'number' && Number.isFinite(c.winratePct) ? c.winratePct : null,
      scoreLead: typeof c.scoreLead === 'number' && Number.isFinite(c.scoreLead) ? c.scoreLead : null,
      pv: Array.isArray(c.pv) ? c.pv.filter((s) => typeof s === 'string') : []
    }));
  }

  function requestReplayAnalysis() {
    if (!aiAnalysisEnabled || !CHART_GAMES.includes(gameType) || !snapshots.length) return;
    const payload = buildReplayAnalyzePayload();
    if (!payload || payload.key === lastAnalysisKey) return;
    lastAnalysisKey = payload.key;
    const seq = ++analysisSeq;
    abortReplayAnalysisRequest();
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    analysisAbort = controller;
    analysisInFlight = true;
    updateReplayAiButton();
    const fetchFn = typeof authFetch === 'function' ? authFetch : fetch;
    const opts = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload.body)
    };
    if (typeof authFetch !== 'function') opts.credentials = 'include';
    if (controller) opts.signal = controller.signal;
    Promise.resolve()
      .then(() => fetchFn(payload.url, opts))
      .then((res) => {
        if (!res || !res.ok) return null;
        return res.json().catch(() => null);
      })
      .then((data) => {
        if (seq !== analysisSeq || !aiAnalysisEnabled) return;
        analysisInFlight = false;
        analysisAbort = null;
        updateReplayAiButton();
        aiCandidates = normalizeReplayCandidates(data);
        hoveredCandidate = null;
        if (snapshots.length && ctx) renderCurrentStep(false, true);
      })
      .catch(() => {
        if (seq !== analysisSeq || !aiAnalysisEnabled) return;
        analysisInFlight = false;
        analysisAbort = null;
        aiCandidates = [];
        hoveredCandidate = null;
        lastAnalysisKey = '';
        updateReplayAiButton();
        if (snapshots.length && ctx) renderCurrentStep(false, true);
      });
  }

  function formatCandidateScoreText(scoreLead) {
    const n = toFiniteNumber(scoreLead);
    if (n === null) return '';
    if (n > 0) return `+${n.toFixed(1)}`;
    if (n < 0) return n.toFixed(1);
    return '0.0';
  }

  function drawReplayCandidateText(text, x, y, size) {
    ctx.font = `bold ${size}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.68)';
    ctx.lineWidth = Math.max(2, size * 0.26);
    ctx.strokeText(text, x, y);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, x, y);
  }

  function formatGomokuAdvantage(score) {
    if (!score || typeof score !== 'object') return '';
    const v = Number(score.value);
    if (!Number.isFinite(v)) return '';
    if (score.type === 'mate') return `杀${Math.abs(v)}`;
    if (score.type === 'cp') {
      const pawn = v / 100;
      return `${pawn >= 0 ? '+' : '-'}${Math.abs(pawn).toFixed(1)}`;
    }
    return '';
  }

  function drawReplayAiCandidates(pad, cell, board, radius) {
    if (!aiAnalysisEnabled || !aiCandidates.length || gameType === 'xiangqi') return;
    const palette = gameType === 'gomoku'
      ? [
          { stroke: 'rgba(34, 197, 94, 0.85)', fill: 'rgba(34, 197, 94, 0.22)' },
          { stroke: 'rgba(59, 130, 246, 0.78)', fill: 'rgba(59, 130, 246, 0.20)' },
          { stroke: 'rgba(249, 115, 22, 0.75)', fill: 'rgba(249, 115, 22, 0.20)' }
        ]
      : [
          { stroke: 'rgba(16, 185, 129, 0.95)', fill: 'rgba(16, 185, 129, 0.22)' },
          { stroke: 'rgba(59, 130, 246, 0.95)', fill: 'rgba(59, 130, 246, 0.20)' },
          { stroke: 'rgba(245, 158, 11, 0.95)', fill: 'rgba(245, 158, 11, 0.20)' },
          { stroke: 'rgba(156, 163, 175, 0.95)', fill: 'rgba(156, 163, 175, 0.20)' }
        ];
    for (let i = 0; i < aiCandidates.length; i++) {
      const cand = aiCandidates[i];
      if (!cand) continue;
      if (board && board[cand.row] && board[cand.row][cand.col] !== 0) continue;
      const x = pad + cand.col * cell;
      const y = pad + cand.row * cell;
      const colors = palette[Math.min(i, palette.length - 1)];
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, radius + cell * 0.02, 0, Math.PI * 2);
      ctx.fillStyle = colors.fill;
      ctx.fill();
      ctx.strokeStyle = colors.stroke;
      ctx.lineWidth = 2.4;
      ctx.stroke();
      const wrText = typeof cand.winratePct === 'number' && Number.isFinite(cand.winratePct) ? `${Math.round(cand.winratePct)}%` : '';
      const scText = gameType === 'gomoku'
        ? formatGomokuAdvantage(cand.score)
        : (typeof cand.scoreLead === 'number' && Number.isFinite(cand.scoreLead) ? formatCandidateScoreText(cand.scoreLead) : '');
      if (wrText || scText) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        if (wrText && scText) {
          drawReplayCandidateText(wrText, x, y - 5, 9);
          drawReplayCandidateText(scText, x, y + 6, 8);
        } else {
          drawReplayCandidateText(wrText || scText, x, y, 9);
        }
      }
      ctx.restore();
    }
  }

  function replayNextColorForSnapshot(snap) {
    if (trialMode && TRIAL_GAMES.includes(gameType)) return trialNextColor === 2 ? 2 : 1;
    const mc = snap && typeof snap.moveCount === 'number' ? snap.moveCount : currentStep;
    return mc % 2 === 0 ? 1 : 2;
  }

  function drawReplayHoveredPv(pad, cell, board, radius, snap) {
    if (!aiAnalysisEnabled || !hoveredCandidate || !aiCandidates.length) return;
    if (gameType === 'xiangqi') return;
    const cand = aiCandidates[hoveredCandidate.index];
    if (!cand || !Array.isArray(cand.pv) || !cand.pv.length) return;
    if (gameType === 'gomoku') {
      if (typeof BoardVisuals === 'undefined' || !BoardVisuals || typeof BoardVisuals.drawGomokuPv !== 'function') return;
      BoardVisuals.drawGomokuPv(
        ctx,
        cand.pv,
        replayNextColorForSnapshot(snap),
        (row, col) => ({ x: pad + col * cell, y: pad + row * cell }),
        radius
      );
      return;
    }
    if (typeof BoardVisuals === 'undefined' || !BoardVisuals || typeof BoardVisuals.drawPvVariation !== 'function') return;
    BoardVisuals.drawPvVariation(
      ctx,
      cand.pv,
      replayNextColorForSnapshot(snap),
      (row, col) => ({ x: pad + col * cell, y: pad + row * cell }),
      radius,
      board
    );
  }

  function currentReplaySnapshot() {
    if (!snapshots.length) return null;
    const idx = Math.max(0, Math.min(snapshots.length - 1, currentStep));
    return (trialMode && TRIAL_GAMES.includes(gameType)) ? buildTrialSnapshot() : snapshots[idx];
  }

  function eventToReplayLogical(e) {
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    let logicalW = 680;
    let logicalH = 680;
    if (gameType === 'gomoku') {
      logicalW = 38 * 2 + 38 * 14;
      logicalH = logicalW;
    } else if (gameType === 'xiangqi') {
      logicalW = 56 * 2 + 56 * 8;
      logicalH = 56 * 2 + 56 * 9;
    }
    return {
      x: (e.clientX - rect.left) * (logicalW / rect.width),
      y: (e.clientY - rect.top) * (logicalH / rect.height)
    };
  }

  function eventToReplayCell(e) {
    const pt = eventToReplayLogical(e);
    if (!pt) return null;
    if (gameType === 'go') {
      const cell = 34;
      const pad = 34;
      const col = Math.round((pt.x - pad) / cell);
      const row = Math.round((pt.y - pad) / cell);
      if (row < 0 || row >= 19 || col < 0 || col >= 19) return null;
      return { row, col };
    }
    if (gameType === 'gomoku') {
      const cell = 38;
      const pad = 38;
      const col = Math.round((pt.x - pad) / cell);
      const row = Math.round((pt.y - pad) / cell);
      if (row < 0 || row >= 15 || col < 0 || col >= 15) return null;
      return { row, col };
    }
    if (gameType === 'xiangqi') {
      const cell = 56;
      const pad = 56;
      const dc = Math.round((pt.x - pad) / cell);
      const dr = Math.round((pt.y - pad) / cell);
      if (dc < 0 || dc > 8 || dr < 0 || dr > 9) return null;
      if (flippedXiangqi) return { row: 9 - dr, col: 8 - dc };
      return { row: dr, col: dc };
    }
    return null;
  }

  function eventToReplayGoCell(e) {
    if (gameType !== 'go') return null;
    return eventToReplayCell(e);
  }

  function replayXiangqiCellPixel(row, col) {
    const cell = 56;
    const padX = 56;
    const padY = 56;
    const dc = flippedXiangqi ? (8 - col) : col;
    const dr = flippedXiangqi ? (9 - row) : row;
    return { x: padX + dc * cell, y: padY + dr * cell, cell };
  }

  function findReplayCandidateIndexAt(e) {
    if (!aiCandidates.length) return -1;
    const snap = currentReplaySnapshot();
    const board = snap && snap.board;
    if (gameType === 'xiangqi') {
      const pt = eventToReplayLogical(e);
      if (!pt) return -1;
      const threshold = 56 * 0.45;
      for (let i = 0; i < aiCandidates.length; i++) {
        const c = aiCandidates[i];
        if (!c || !c.from || !c.to) continue;
        const fp = replayXiangqiCellPixel(c.from.row, c.from.col);
        const tp = replayXiangqiCellPixel(c.to.row, c.to.col);
        if (Math.hypot(pt.x - fp.x, pt.y - fp.y) < threshold || Math.hypot(pt.x - tp.x, pt.y - tp.y) < threshold) return i;
      }
      return -1;
    }
    const cell = eventToReplayCell(e);
    if (!cell) return -1;
    for (let i = 0; i < aiCandidates.length; i++) {
      const c = aiCandidates[i];
      if (!c || c.row !== cell.row || c.col !== cell.col) continue;
      if (board && board[c.row] && board[c.row][c.col] !== 0) continue;
      return i;
    }
    return -1;
  }

  function findReplayCandidateAtCell(cell) {
    if (!cell || !aiCandidates.length || gameType === 'xiangqi') return -1;
    const snap = currentReplaySnapshot();
    const board = snap && snap.board;
    for (let i = 0; i < aiCandidates.length; i++) {
      const c = aiCandidates[i];
      if (!c || c.row !== cell.row || c.col !== cell.col) continue;
      if (board && board[c.row] && board[c.row][c.col] !== 0) continue;
      return i;
    }
    return -1;
  }

  function onReplayBoardMouseMove(e) {
    if (!TRIAL_GAMES.includes(gameType) || !aiCandidates.length) return;
    const cell = eventToReplayCell(e);
    const idx = findReplayCandidateIndexAt(e);
    const next = idx >= 0 && cell ? { index: idx, row: cell.row, col: cell.col } : null;
    const prev = hoveredCandidate;
    const changed = (!!prev !== !!next)
      || (prev && next && (prev.index !== next.index || prev.row !== next.row || prev.col !== next.col));
    if (!changed) return;
    hoveredCandidate = next;
    renderCurrentStep(false, true);
  }

  function onReplayBoardMouseLeave() {
    if (!hoveredCandidate) return;
    hoveredCandidate = null;
    renderCurrentStep(false, true);
  }

  function updateBlunderButtons(points) {
    const prevBtn = document.getElementById('btnPrevBlunder');
    const nextBtn = document.getElementById('btnNextBlunder');
    const list = Array.isArray(points) ? points : [];
    blunderSteps = CHART_GAMES.includes(gameType) ? list.filter((p) => p.bad).map((p) => p.moveCount) : [];
    const show = blunderSteps.length > 0;
    if (prevBtn) {
      prevBtn.classList.toggle('hidden', !show);
      const prevStep = blunderSteps.slice().reverse().find((s) => s < currentStep);
      prevBtn.disabled = !show || prevStep === undefined;
    }
    if (nextBtn) {
      nextBtn.classList.toggle('hidden', !show);
      const nextStep = blunderSteps.find((s) => s > currentStep);
      nextBtn.disabled = !show || nextStep === undefined;
    }
  }

  function jumpBlunder(direction) {
    if (!blunderSteps.length) return;
    const target = direction < 0
      ? blunderSteps.slice().reverse().find((s) => s < currentStep)
      : blunderSteps.find((s) => s > currentStep);
    if (target === undefined) return;
    goToStep(target, true);
  }

  function createXiangqiInitialBoard() {
    return [
      [8, 9, 10, 11, 12, 11, 10, 9, 8],
      [0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 13, 0, 0, 0, 0, 0, 13, 0],
      [14, 0, 14, 0, 14, 0, 14, 0, 14],
      [0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0, 0, 0, 0],
      [7, 0, 7, 0, 7, 0, 7, 0, 7],
      [0, 6, 0, 0, 0, 0, 0, 6, 0],
      [0, 0, 0, 0, 0, 0, 0, 0, 0],
      [1, 2, 3, 4, 5, 4, 3, 2, 1]
    ];
  }

  // ===================== 围棋提子算法 =====================
  function getGoGroup(board, startR, startC, size) {
    const color = board[startR][startC];
    const visited = new Set();
    const stones = [];
    const liberties = new Set();
    const stack = [[startR, startC]];
    const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];

    while (stack.length) {
      const [r, c] = stack.pop();
      const key = `${r},${c}`;
      if (visited.has(key)) continue;
      visited.add(key);
      stones.push([r, c]);

      for (let i = 0; i < 4; i++) {
        const nr = r + dirs[i][0];
        const nc = c + dirs[i][1];
        if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
        const v = board[nr][nc];
        if (v === 0) {
          liberties.add(`${nr},${nc}`);
        } else if (v === color && !visited.has(`${nr},${nc}`)) {
          stack.push([nr, nc]);
        }
      }
    }
    return { stones, liberties: liberties.size };
  }

  function buildSnapshots() {
    snapshots = [];

    if (gameType === 'gomoku') {
      const size = 15;
      const board = createEmptyBoard(size, size);
      const numbers = createEmptyBoard(size, size);
      snapshots.push({ board: cloneBoard(board), numbers: cloneBoard(numbers), lastMove: null, note: '初始空盘', moveCount: 0 });
      moves.forEach((raw, idx) => {
        const row = Number(raw.row ?? raw.r ?? (Array.isArray(raw) ? raw[0] : -1));
        const col = Number(raw.col ?? raw.c ?? (Array.isArray(raw) ? raw[1] : -1));
        const color = Number(raw.color ?? (Array.isArray(raw) ? raw[2] : undefined)) || ((idx % 2 === 0) ? 1 : 2);
        if (row >= 0 && row < size && col >= 0 && col < size) {
          board[row][col] = color;
          numbers[row][col] = idx + 1;
        }
        const side = color === 1 ? '黑棋' : '白棋';
        snapshots.push({
          board: cloneBoard(board),
          numbers: cloneBoard(numbers),
          lastMove: { row, col, color },
          moveCount: idx + 1,
          note: `第 ${idx + 1} 手 · ${side} (${row + 1}, ${col + 1})`
        });
      });
      return;
    }

    if (gameType === 'go') {
      const size = 19;
      const board = createEmptyBoard(size, size);
      const numbers = createEmptyBoard(size, size);
      snapshots.push({ board: cloneBoard(board), numbers: cloneBoard(numbers), lastMove: null, note: '初始空盘', moveCount: 0 });

      const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
      moves.forEach((raw, idx) => {
        const color = Number(raw.color ?? (Array.isArray(raw) ? raw[2] : undefined)) || ((idx % 2 === 0) ? 1 : 2);
        const side = color === 1 ? '黑棋' : '白棋';
        const isPass = !!raw.pass || (Array.isArray(raw) && (Number(raw[0]) < 0 || Number(raw[1]) < 0));
        if (isPass) {
          snapshots.push({
            board: cloneBoard(board),
            numbers: cloneBoard(numbers),
            lastMove: { pass: true, color },
            moveCount: idx + 1,
            note: `第 ${idx + 1} 手 · ${side} 弃权 (Pass)`
          });
          return;
        }
        const row = Number(raw.row ?? raw.r ?? (Array.isArray(raw) ? raw[0] : -1));
        const col = Number(raw.col ?? raw.c ?? (Array.isArray(raw) ? raw[1] : -1));
        let capturedCount = 0;
        if (row >= 0 && row < size && col >= 0 && col < size) {
          board[row][col] = color;
          numbers[row][col] = idx + 1;
          const opp = color === 1 ? 2 : 1;
          for (let i = 0; i < 4; i++) {
            const nr = row + dirs[i][0];
            const nc = col + dirs[i][1];
            if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
            if (board[nr][nc] === opp) {
              const g = getGoGroup(board, nr, nc, size);
              if (g.liberties === 0) {
                g.stones.forEach(([sr, sc]) => {
                  board[sr][sc] = 0;
                  numbers[sr][sc] = 0;
                  capturedCount++;
                });
              }
            }
          }
          // 防自杀棋残留在异常谱中
          const selfG = getGoGroup(board, row, col, size);
          if (selfG.liberties === 0) {
            selfG.stones.forEach(([sr, sc]) => {
              board[sr][sc] = 0;
              numbers[sr][sc] = 0;
            });
          }
        }
        const capTip = capturedCount > 0 ? ` · 提子 ${capturedCount} 枚` : '';
        snapshots.push({
          board: cloneBoard(board),
          numbers: cloneBoard(numbers),
          lastMove: { row, col, color, capturedCount },
          moveCount: idx + 1,
          note: `第 ${idx + 1} 手 · ${side} (${row + 1}, ${col + 1})${capTip}`
        });
      });
      return;
    }

    if (gameType === 'xiangqi') {
      const board = createXiangqiInitialBoard();
      snapshots.push({ board: cloneBoard(board), lastMove: null, moveCount: 0, note: '初始布阵（红方先手）' });
      moves.forEach((raw, idx) => {
        const fromRow = Number(raw.fromRow ?? (raw.from && raw.from.row) ?? (Array.isArray(raw) ? raw[0] : NaN));
        const fromCol = Number(raw.fromCol ?? (raw.from && raw.from.col) ?? (Array.isArray(raw) ? raw[1] : NaN));
        const toRow = Number(raw.toRow ?? (raw.to && raw.to.row) ?? (Array.isArray(raw) ? raw[2] : NaN));
        const toCol = Number(raw.toCol ?? (raw.to && raw.to.col) ?? (Array.isArray(raw) ? raw[3] : NaN));
        let piece = 0;
        let captured = 0;
        if (
          Number.isFinite(fromRow) && Number.isFinite(fromCol) &&
          Number.isFinite(toRow) && Number.isFinite(toCol) &&
          fromRow >= 0 && fromRow < 10 && fromCol >= 0 && fromCol < 9 &&
          toRow >= 0 && toRow < 10 && toCol >= 0 && toCol < 9
        ) {
          piece = board[fromRow][fromCol];
          captured = board[toRow][toCol];
          board[toRow][toCol] = piece;
          board[fromRow][fromCol] = 0;
        }
        const side = piece ? (piece <= 7 ? '红方' : '黑方') : ((idx % 2 === 0) ? '红方' : '黑方');
        const pChar = XIANGQI_CHARS[piece] || '';
        const capText = captured ? ` 吃${XIANGQI_CHARS[captured] || '子'}` : '';
        snapshots.push({
          board: cloneBoard(board),
          lastMove: { fromRow, fromCol, toRow, toCol, piece, captured },
          moveCount: idx + 1,
          note: `第 ${idx + 1} 步 · ${side}${pChar}${capText}`
        });
      });
    }
  }

  // ===================== 棋盘绘制（接入 BoardVisuals 公共视觉） =====================
  function getBoardPrefs(game) {
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.getPrefs === 'function') {
      return BoardVisuals.getPrefs(game);
    }
    return { theme: 'kaya', showCoords: game === 'go', showHover: true, pieceStyle: 'wood', moveNumberMode: fallbackMoveNumberMode };
  }

  function currentMoveNumberMode(game) {
    const prefs = getBoardPrefs(game || gameType || 'go');
    const mode = prefs && prefs.moveNumberMode ? prefs.moveNumberMode : 'none';
    return ['none', 'last1', 'last10', 'all'].includes(mode) ? mode : 'none';
  }

  function shouldShowReplayNumber(num, total, mode) {
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.shouldShowMoveNumber === 'function') {
      return BoardVisuals.shouldShowMoveNumber(num, total, mode);
    }
    if (mode === 'none') return false;
    if (mode === 'all') return true;
    if (mode === 'last1') return num === total;
    return num >= Math.max(1, total - 9) && num <= total;
  }

  function drawReplayMoveNumber(x, y, num, color, radius) {
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.drawMoveNumber === 'function') {
      BoardVisuals.drawMoveNumber(ctx, x, y, num, color, radius);
      return;
    }
    ctx.save();
    ctx.fillStyle = color === 1 ? '#ffffff' : '#111111';
    ctx.font = `bold ${Math.max(7, Math.round(radius * 0.86))}px "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(num), x, y + 0.5);
    ctx.restore();
  }

  function currentBoardTheme(game) {
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.getTheme === 'function') {
      const prefs = getBoardPrefs(game);
      return BoardVisuals.getTheme(prefs.theme);
    }
    return { id: 'kaya', from: '#e6c882', to: '#d8b263', line: '#3e2f1c', coord: '#5a452a', wood: true, grain: 0.045, grainColor: '#7a5a2c' };
  }

  function setupCanvas(logicalW, logicalH) {
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.setupHiDpiCanvas === 'function') {
      BoardVisuals.setupHiDpiCanvas(canvas, ctx, logicalW, logicalH);
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(logicalW * dpr);
    canvas.height = Math.round(logicalH * dpr);
    canvas.style.width = `${logicalW}px`;
    canvas.style.height = `${logicalH}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function paintBoardBackground(w, h, theme) {
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.drawBoardBackground === 'function') {
      BoardVisuals.drawBoardBackground(ctx, w, h, theme);
      return;
    }
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, theme.from);
    bg.addColorStop(1, theme.to);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
  }

  function drawStone(x, y, radius, color, alpha) {
    ctx.save();
    if (alpha !== undefined) ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.beginPath();
    ctx.arc(x + 1.6, y + 2.4, radius + 0.4, 0, Math.PI * 2);
    ctx.fill();

    const grad = ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.4, radius * 0.1, x, y, radius);
    if (color === 1) {
      grad.addColorStop(0, '#5c6066');
      grad.addColorStop(0.55, '#23262b');
      grad.addColorStop(1, '#0a0b0d');
    } else {
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.6, '#f1f1ee');
      grad.addColorStop(1, '#cfcfca');
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = color === 1 ? 'rgba(0, 0, 0, 0.55)' : 'rgba(70, 62, 50, 0.38)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  function lastMovePalette(theme, onWhite) {
    if (theme.id === 'ink') return onWhite ? '#1e242b' : '#f0f3f6';
    return '#c62828';
  }

  function renderGomokuOrGo(snap, size) {
    const cell = size === 19 ? 34 : 38;
    const pad = cell;
    const total = pad * 2 + cell * (size - 1);
    setupCanvas(total, total);
    const game = size === 19 ? 'go' : 'gomoku';
    const theme = currentBoardTheme(game);
    const prefs = getBoardPrefs(game);
    paintBoardBackground(total, total, theme);

    // 棋盘线
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1;
    for (let i = 0; i < size; i++) {
      const p = pad + i * cell;
      ctx.beginPath();
      ctx.moveTo(pad, p);
      ctx.lineTo(pad + (size - 1) * cell, p);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(p, pad);
      ctx.lineTo(p, pad + (size - 1) * cell);
      ctx.stroke();
    }

    // 外框微加粗
    ctx.lineWidth = 1.8;
    ctx.strokeRect(pad, pad, (size - 1) * cell, (size - 1) * cell);

    // 星位
    const stars = size === 19
      ? [[3, 3], [3, 9], [3, 15], [9, 3], [9, 9], [9, 15], [15, 3], [15, 9], [15, 15]]
      : [[3, 3], [3, 11], [7, 7], [11, 3], [11, 11]];
    ctx.fillStyle = theme.line;
    stars.forEach(([r, c]) => {
      ctx.beginPath();
      ctx.arc(pad + c * cell, pad + r * cell, size === 19 ? 4 : 3, 0, Math.PI * 2);
      ctx.fill();
    });

    // 坐标刻度（围棋 A-T 跳过 I；行 19-1 / 15-1）
    if (prefs.showCoords) {
      ctx.fillStyle = theme.coord;
      ctx.font = `${size === 19 ? 11 : 10}px "Microsoft YaHei", "PingFang SC", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const offset = cell * 0.46;
      const cols = size === 19 ? GO_COLS : GOMOKU_COLS;
      for (let i = 0; i < size; i++) {
        const p = pad + i * cell;
        ctx.fillText(cols[i], p, offset);
        ctx.fillText(cols[i], p, total - offset);
        const num = String(size - i);
        ctx.fillText(num, offset, p);
        ctx.fillText(num, total - offset, p);
      }
    }

    const radius = cell * (size === 19 ? 0.42 : 0.4);
    const board = snap.board;
    const nums = snap.numbers;
    const moveMode = currentMoveNumberMode(game);
    const totalMoves = typeof snap.moveCount === 'number' ? snap.moveCount : Math.max(0, snapshots.length - 1);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const v = board[r][c];
        if (!v) continue;
        const x = pad + c * cell;
        const y = pad + r * cell;
        drawStone(x, y, radius, v);
        if (nums && nums[r][c] > 0 && shouldShowReplayNumber(nums[r][c], totalMoves, moveMode)) {
          drawReplayMoveNumber(x, y, nums[r][c], v, radius);
        }
      }
    }

    // 最后落子标记
    if (snap.lastMove && !snap.lastMove.pass) {
      const { row, col } = snap.lastMove;
      if (row >= 0 && row < size && col >= 0 && col < size) {
        const x = pad + col * cell;
        const y = pad + row * cell;
        const onWhite = board[row] && board[row][col] === 2;
        const markColor = lastMovePalette(theme, onWhite);
        const lastNum = nums && nums[row] && nums[row][col] ? nums[row][col] : 0;
        const lastNumberShown = lastNum > 0 && shouldShowReplayNumber(lastNum, totalMoves, moveMode);
        if (!lastNumberShown) {
          ctx.fillStyle = markColor;
          ctx.beginPath();
          ctx.arc(x, y, cell * 0.14, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.strokeStyle = markColor;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(x, y, radius + 1.5, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    if ((gameType === 'go' && size === 19) || (gameType === 'gomoku' && size === 15)) {
      drawReplayAiCandidates(pad, cell, board, radius);
      drawReplayHoveredPv(pad, cell, board, radius, snap);
    }
  }

  function drawXiangqiPositionMarks(theme, padX, padY, cell, mapR, mapC) {
    const points = [
      [2, 1], [2, 7], [7, 1], [7, 7],
      [3, 0], [3, 2], [3, 4], [3, 6], [3, 8],
      [6, 0], [6, 2], [6, 4], [6, 6], [6, 8]
    ];
    const gap = 3;
    const len = 5;
    ctx.save();
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1;
    ctx.lineCap = 'butt';
    for (const [r, c] of points) {
      const dc = mapC(c);
      const x = padX + dc * cell;
      const y = padY + mapR(r) * cell;
      const sx = dc === 0 ? [1] : (dc === 8 ? [-1] : [-1, 1]);
      const sy = [1, -1];
      for (const dx of sx) {
        for (const dy of sy) {
          ctx.beginPath();
          ctx.moveTo(x + dx * gap, y + dy * gap);
          ctx.lineTo(x + dx * (gap + len), y + dy * gap);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(x + dx * gap, y + dy * gap);
          ctx.lineTo(x + dx * gap, y + dy * (gap + len));
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  function drawXiangqiPiece(x, y, piece, cell, prefs) {
    const radius = cell * 0.42;
    const isRed = piece <= 7;
    const contrast = prefs.pieceStyle === 'contrast';
    const RED = '#b82e24';
    const INK = '#1e242b';

    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.26)';
    ctx.beginPath();
    ctx.arc(x + 1.5, y + 2.5, radius, 0, Math.PI * 2);
    ctx.fill();

    if (contrast) {
      const g = ctx.createRadialGradient(x - radius * 0.3, y - radius * 0.35, radius * 0.1, x, y, radius);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(1, '#f4f1ea');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = isRed ? RED : INK;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, radius - 1.2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = isRed ? RED : INK;
      ctx.font = `900 ${cell * 0.6}px "Microsoft YaHei", "PingFang SC", "SimHei", sans-serif`;
    } else {
      const g = ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.4, radius * 0.1, x, y, radius);
      g.addColorStop(0, '#fdf1d2');
      g.addColorStop(0.55, '#f0dcae');
      g.addColorStop(1, '#d6b57a');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(92, 66, 34, 0.62)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = isRed ? 'rgba(184, 46, 36, 0.72)' : 'rgba(30, 36, 43, 0.62)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(x, y, radius * 0.8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = isRed ? RED : INK;
      ctx.font = `bold ${cell * 0.52}px "KaiTi", "STKaiti", "Microsoft YaHei", serif`;
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(XIANGQI_CHARS[piece] || '', x, y + 1);
    ctx.restore();
  }

  function replayXiangqiBadge(cand) {
    if (cand && cand.score && cand.score.type === 'mate' && Number.isFinite(Number(cand.score.value))) {
      return `杀${Math.abs(Number(cand.score.value))}`;
    }
    if (cand && typeof cand.winratePct === 'number' && Number.isFinite(cand.winratePct)) {
      return `${Math.round(cand.winratePct)}%`;
    }
    return formatGomokuAdvantage(cand && cand.score);
  }

  function drawReplayXiangqiCandidates(padX, padY, cell, mapR, mapC) {
    if (gameType !== 'xiangqi' || !aiAnalysisEnabled || !aiCandidates.length) return;
    if (hoveredCandidate) return;
    if (typeof BoardVisuals === 'undefined' || !BoardVisuals || typeof BoardVisuals.drawXiangqiArrow !== 'function') return;
    const palette = [
      { color: '#22c55e', lineWidth: 7 },
      { color: '#3b82f6', lineWidth: 5 },
      { color: '#f97316', lineWidth: 4.5 }
    ];
    for (let i = 0; i < aiCandidates.length; i++) {
      const cand = aiCandidates[i];
      if (!cand || !cand.from || !cand.to) continue;
      const colors = palette[Math.min(i, palette.length - 1)];
      const fromPt = { x: padX + mapC(cand.from.col) * cell, y: padY + mapR(cand.from.row) * cell };
      const toPt = { x: padX + mapC(cand.to.col) * cell, y: padY + mapR(cand.to.row) * cell };
      BoardVisuals.drawXiangqiArrow(ctx, fromPt, toPt, {
        color: colors.color,
        lineWidth: colors.lineWidth,
        alpha: 0.78,
        badgeText: replayXiangqiBadge(cand),
        headLen: 14
      });
    }
  }

  function drawReplayXiangqiHoveredPv(padX, padY, cell, mapR, mapC, snap) {
    if (gameType !== 'xiangqi' || !aiAnalysisEnabled || !hoveredCandidate || !aiCandidates.length) return;
    if (typeof BoardVisuals === 'undefined' || !BoardVisuals || typeof BoardVisuals.drawXiangqiArrow !== 'function') return;
    const cand = aiCandidates[hoveredCandidate.index];
    if (!cand) return;
    let pv = Array.isArray(cand.pv) ? cand.pv.slice(0, 6) : [];
    if (!pv.length && cand.from && cand.to) {
      pv = [{ from: cand.from, to: cand.to, uci: cand.uci || '' }];
    }
    if (!pv.length) return;
    const startSide = replayNextColorForSnapshot(snap) === 2 ? 2 : 1;
    for (let i = 0; i < pv.length && i < 6; i++) {
      const m = pv[i];
      if (!m || !m.from || !m.to) continue;
      const side = i % 2 === 0 ? startSide : (startSide === 1 ? 2 : 1);
      const color = side === 1 ? '#ef4444' : '#38bdf8';
      const fromPt = { x: padX + mapC(m.from.col) * cell, y: padY + mapR(m.from.row) * cell };
      const toPt = { x: padX + mapC(m.to.col) * cell, y: padY + mapR(m.to.row) * cell };
      BoardVisuals.drawXiangqiArrow(ctx, fromPt, toPt, {
        color: color,
        lineWidth: 4,
        alpha: 0.72,
        badgeText: String(i + 1),
        headLen: 12
      });
    }
  }

  function renderXiangqi(snap) {
    const cols = 9;
    const rows = 10;
    const cell = 56;
    const padX = cell;
    const padY = cell;
    const w = padX * 2 + cell * (cols - 1);
    const h = padY * 2 + cell * (rows - 1);
    setupCanvas(w, h);
    const theme = currentBoardTheme('xiangqi');
    const prefs = getBoardPrefs('xiangqi');
    paintBoardBackground(w, h, theme);

    const mapR = r => (flippedXiangqi ? (rows - 1 - r) : r);
    const mapC = c => (flippedXiangqi ? (cols - 1 - c) : c);

    // 棋盘网格
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1.2;
    for (let r = 0; r < rows; r++) {
      const y = padY + r * cell;
      ctx.beginPath();
      ctx.moveTo(padX, y);
      ctx.lineTo(padX + (cols - 1) * cell, y);
      ctx.stroke();
    }
    for (let c = 0; c < cols; c++) {
      const x = padX + c * cell;
      if (c === 0 || c === cols - 1) {
        ctx.beginPath();
        ctx.moveTo(x, padY);
        ctx.lineTo(x, padY + (rows - 1) * cell);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(x, padY);
        ctx.lineTo(x, padY + 4 * cell);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x, padY + 5 * cell);
        ctx.lineTo(x, padY + (rows - 1) * cell);
        ctx.stroke();
      }
    }

    // 外边框
    ctx.lineWidth = 2;
    ctx.strokeRect(padX, padY, (cols - 1) * cell, (rows - 1) * cell);

    // 九宫米字斜线
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(padX + 3 * cell, padY);
    ctx.lineTo(padX + 5 * cell, padY + 2 * cell);
    ctx.moveTo(padX + 5 * cell, padY);
    ctx.lineTo(padX + 3 * cell, padY + 2 * cell);
    ctx.moveTo(padX + 3 * cell, padY + 7 * cell);
    ctx.lineTo(padX + 5 * cell, padY + 9 * cell);
    ctx.moveTo(padX + 5 * cell, padY + 7 * cell);
    ctx.lineTo(padX + 3 * cell, padY + 9 * cell);
    ctx.stroke();

    // 传统折角花标：4 炮位 + 10 兵/卒位
    drawXiangqiPositionMarks(theme, padX, padY, cell, mapR, mapC);

    // 楚河汉界
    ctx.save();
    ctx.font = `${cell * 0.6}px "KaiTi", "STKaiti", "SimSun", serif`;
    ctx.fillStyle = theme.id === 'ink' ? '#a9b3bf' : (theme.id === 'kaya' ? '#7a4a1e' : theme.coord);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = 0.88;
    const riverY = padY + 4.5 * cell;
    ctx.fillText('楚', padX + 1.5 * cell, riverY);
    ctx.fillText('河', padX + 2.5 * cell, riverY);
    ctx.fillText('汉', padX + 5.5 * cell, riverY);
    ctx.fillText('界', padX + 6.5 * cell, riverY);
    ctx.restore();

    // 坐标刻度（遵循偏好与翻转）
    if (prefs.showCoords) {
      ctx.fillStyle = theme.coord;
      ctx.font = '11px "Microsoft YaHei", "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const padTop = cell * 0.45;
      const padBottom = h - cell * 0.45;
      for (let c = 0; c < cols; c++) {
        const x = padX + mapC(c) * cell;
        ctx.fillText(flippedXiangqi ? CN_NUMS[c] : String(c + 1), x, padTop);
        ctx.fillText(flippedXiangqi ? String(c + 1) : CN_NUMS[c], x, padBottom);
      }
    }

    // 起止点高亮（起：绿，止：金）
    if (snap.lastMove) {
      const { fromRow, fromCol, toRow, toCol } = snap.lastMove;
      if (Number.isFinite(fromRow) && Number.isFinite(fromCol)) {
        const fx = padX + mapC(fromCol) * cell;
        const fy = padY + mapR(fromRow) * cell;
        ctx.save();
        ctx.strokeStyle = '#38d97c';
        ctx.lineWidth = 3;
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(fx - cell * 0.44, fy - cell * 0.44, cell * 0.88, cell * 0.88);
        ctx.restore();
      }
      if (Number.isFinite(toRow) && Number.isFinite(toCol)) {
        const tx = padX + mapC(toCol) * cell;
        const ty = padY + mapR(toRow) * cell;
        ctx.save();
        ctx.strokeStyle = '#ffd54f';
        ctx.lineWidth = 3.2;
        ctx.strokeRect(tx - cell * 0.46, ty - cell * 0.46, cell * 0.92, cell * 0.92);
        ctx.restore();
      }
    }

    // 棋子
    const board = snap.board;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const piece = board[r][c];
        if (!piece) continue;
        const x = padX + mapC(c) * cell;
        const y = padY + mapR(r) * cell;
        drawXiangqiPiece(x, y, piece, cell, prefs);
      }
    }

    // 试下模式选中棋子高亮
    if (trialMode && trialSelected && Number.isInteger(trialSelected.row) && Number.isInteger(trialSelected.col)) {
      const sx = padX + mapC(trialSelected.col) * cell;
      const sy = padY + mapR(trialSelected.row) * cell;
      ctx.save();
      ctx.strokeStyle = theme.id === 'ink' ? '#f0f3f6' : '#1d4ed8';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(sx, sy, cell * 0.44, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    drawReplayXiangqiCandidates(padX, padY, cell, mapR, mapC);
    drawReplayXiangqiHoveredPv(padX, padY, cell, mapR, mapC, snap);
  }

  // ===================== 阶段 85：手数模式 / 胜率曲线 / 变化树 =====================
  const MOVE_MODE_ORDER = ['none', 'last1', 'last10', 'all'];
  const MOVE_MODE_TEXT = { none: '🔢 手数：关', last1: '🔢 手数：最后', last10: '🔢 手数：近10', all: '🔢 手数：全部' };

  function updateNumberToggleBtn() {
    const btn = document.getElementById('btnToggleNumbers');
    if (!btn) return;
    const mode = currentMoveNumberMode(gameType || 'go');
    btn.textContent = MOVE_MODE_TEXT[mode] || MOVE_MODE_TEXT.none;
    btn.classList.toggle('active', mode !== 'none');
  }

  function setMoveNumberMode(mode) {
    const next = MOVE_MODE_ORDER.includes(mode) ? mode : 'none';
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.savePrefs === 'function') {
      BoardVisuals.savePrefs({ moveNumberMode: next });
    } else {
      fallbackMoveNumberMode = next;
    }
    updateNumberToggleBtn();
    renderCurrentStep(false);
  }

  function svgEl(tag, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) {
      Object.keys(attrs).forEach((k) => el.setAttribute(k, attrs[k]));
    }
    return el;
  }

  function formatReplayPointScore(point) {
    if (!point) return '';
    const firstLabel = gameType === 'xiangqi' ? '红' : '黑';
    const secondLabel = gameType === 'xiangqi' ? '黑' : '白';
    if (point.score) {
      if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.formatEngineScore === 'function') {
        const txt = BoardVisuals.formatEngineScore(point.score, firstLabel, secondLabel);
        if (txt) return txt;
      }
      const v = Number(point.score.value);
      if (Number.isFinite(v)) {
        if (point.score.type === 'mate') return `${v >= 0 ? firstLabel : secondLabel} 杀${Math.abs(v)}`;
        if (point.score.type === 'cp') {
          const val = (v / 100).toFixed(1);
          return v >= 0 ? `${firstLabel} +${val}` : `${secondLabel} +${Math.abs(v / 100).toFixed(1)}`;
        }
      }
    }
    if (gameType === 'go') return formatScoreLeadText(point.scoreLead);
    return '';
  }

  function renderEvalChart() {
    const wrap = document.getElementById('replayEvalWrap');
    const svg = document.getElementById('replayEvalChart');
    const info = document.getElementById('replayEvalInfo');
    const titleEl = document.getElementById('replayEvalTitle');
    if (!wrap || !svg) return;
    if (evalPointsCache === null) evalPointsCache = buildEvalPoints(evalHistory);
    const points = evalPointsCache;
    const total = Math.max(0, snapshots.length - 1);
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    if (!CHART_GAMES.includes(gameType) || points.length < 2 || total <= 0) {
      wrap.classList.add('hidden');
      if (info) info.textContent = '';
      updateBlunderButtons([]);
      return;
    }
    wrap.classList.remove('hidden');
    if (titleEl) {
      titleEl.textContent = gameType === 'xiangqi'
        ? '红方胜率'
        : (gameType === 'gomoku' ? '黑方胜率' : '黑方胜率曲线');
    }
    const firstSideName = gameType === 'xiangqi' ? '红方' : '黑方';
    const W = 640;
    const H = 160;
    const left = 10;
    const right = 10;
    const top = 14;
    const bottom = 22;
    const plotW = W - left - right;
    const plotH = H - top - bottom;
    const xAt = (move) => left + (Math.max(0, Math.min(total, move)) / total) * plotW;
    const yAt = (wr) => top + (1 - Math.max(0, Math.min(100, wr)) / 100) * plotH;
    const yMid = yAt(50);
    svg.appendChild(svgEl('line', {
      x1: left, y1: yMid, x2: W - right, y2: yMid,
      stroke: 'rgba(128,128,128,0.65)', 'stroke-width': '1', 'stroke-dasharray': '4 4',
      class: 'replay-eval-mid'
    }));
    [['100%', top], ['50%', yMid], ['0%', H - bottom]].forEach(([txt, y]) => {
      const t = svgEl('text', { x: left + 2, y: Math.max(9, y - 3), 'font-size': '10', class: 'replay-eval-axis' });
      t.setAttribute('style', 'fill: var(--panel-dim, #9db2c4);');
      t.textContent = txt;
      svg.appendChild(t);
    });
    const x0 = svgEl('text', { x: left, y: H - 6, 'font-size': '10', class: 'replay-eval-axis' });
    x0.setAttribute('style', 'fill: var(--panel-dim, #9db2c4);');
    x0.textContent = '0';
    svg.appendChild(x0);
    const xT = svgEl('text', { x: W - right, y: H - 6, 'font-size': '10', 'text-anchor': 'end', class: 'replay-eval-axis' });
    xT.setAttribute('style', 'fill: var(--panel-dim, #9db2c4);');
    xT.textContent = String(total);
    svg.appendChild(xT);
    const coords = points.map((p) => `${xAt(p.moveCount).toFixed(1)},${yAt(p.firstSideWinrate).toFixed(1)}`);
    svg.appendChild(svgEl('polyline', {
      points: coords.join(' '), fill: 'none', stroke: '#3b82f6', 'stroke-width': '2',
      'stroke-linejoin': 'round', 'stroke-linecap': 'round', class: 'replay-eval-line'
    }));
    points.forEach((p) => {
      const cx = xAt(p.moveCount);
      const cy = yAt(p.firstSideWinrate);
      const scoreText = formatReplayPointScore(p);
      const tip = `第 ${p.moveCount} 手 · ${firstSideName}胜率 ${p.firstSideWinrate.toFixed(1)}%${scoreText ? ' · ' + scoreText : ''}${p.bad ? ` · 波动 ${p.delta.toFixed(1)}%` : ''}`;
      if (p.bad) {
        const dot = svgEl('circle', {
          cx: cx.toFixed(1), cy: cy.toFixed(1), r: '4', fill: '#ef4444', stroke: '#ffffff',
          'stroke-width': '1', class: 'replay-eval-bad'
        });
        const title = svgEl('title');
        title.textContent = tip;
        dot.appendChild(title);
        svg.appendChild(dot);
      } else {
        const dot = svgEl('circle', { cx: cx.toFixed(1), cy: cy.toFixed(1), r: '2', fill: '#3b82f6', class: 'replay-eval-dot' });
        const title = svgEl('title');
        title.textContent = tip;
        dot.appendChild(title);
        svg.appendChild(dot);
      }
    });
    const curX = xAt(currentStep);
    svg.appendChild(svgEl('line', {
      x1: curX.toFixed(1), y1: top, x2: curX.toFixed(1), y2: H - bottom,
      stroke: '#d4a017', 'stroke-width': '1.5', 'stroke-dasharray': '3 3', class: 'replay-eval-current'
    }));
    if (info) {
      const curPoint = points.filter((p) => p.moveCount <= currentStep).pop();
      let text = `第 ${currentStep} 手`;
      if (curPoint) {
        text += ` · ${firstSideName}胜率 ${Math.round(curPoint.firstSideWinrate)}%`;
        const sl = formatReplayPointScore(curPoint);
        if (sl) text += ` · ${sl}`;
      }
      const badCount = points.filter((p) => p.bad).length;
      if (badCount > 0) text += ` · 恶手 ${badCount} 处`;
      info.textContent = text;
    }
    updateBlunderButtons(points);
  }

  function goCoordText(row, col) {
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 18 || col < 0 || col > 18) return '';
    return `${GO_COLS[col]}${19 - row}`;
  }

  function placeGoStone(board, numbers, row, col, color, num) {
    const size = 19;
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= size || col < 0 || col >= size) return null;
    if (!board || board[row][col] !== 0) return null;
    const nextBoard = cloneBoard(board);
    const nextNumbers = numbers ? cloneBoard(numbers) : createEmptyBoard(size, size);
    nextBoard[row][col] = color;
    nextNumbers[row][col] = num;
    const opp = color === 1 ? 2 : 1;
    const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    let captured = 0;
    for (let i = 0; i < 4; i++) {
      const nr = row + dirs[i][0];
      const nc = col + dirs[i][1];
      if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
      if (nextBoard[nr][nc] === opp) {
        const g = getGoGroup(nextBoard, nr, nc, size);
        if (g.liberties === 0) {
          g.stones.forEach(([sr, sc]) => {
            nextBoard[sr][sc] = 0;
            nextNumbers[sr][sc] = 0;
          });
          captured += g.stones.length;
        }
      }
    }
    const selfG = getGoGroup(nextBoard, row, col, size);
    if (selfG.liberties === 0) return null;
    return { board: nextBoard, numbers: nextNumbers, captured };
  }

  function xiangqiPieceSide(piece) {
    if (!Number.isInteger(piece)) return 0;
    if (piece >= 1 && piece <= 7) return 1;
    if (piece >= 8 && piece <= 14) return 2;
    return 0;
  }

  function countXiangqiBetween(board, r1, c1, r2, c2) {
    let count = 0;
    if (r1 === r2) {
      const step = c2 > c1 ? 1 : -1;
      for (let c = c1 + step; c !== c2; c += step) {
        if (board[r1][c] !== 0) count++;
      }
      return count;
    }
    if (c1 === c2) {
      const step = r2 > r1 ? 1 : -1;
      for (let r = r1 + step; r !== r2; r += step) {
        if (board[r][c1] !== 0) count++;
      }
      return count;
    }
    return -1;
  }

  function isValidXiangqiTrialMove(board, fr, fc, tr, tc) {
    if (!Array.isArray(board) || !board[fr] || !board[tr]) return false;
    const piece = board[fr][fc];
    const target = board[tr][tc];
    if (!piece) return false;
    const side = xiangqiPieceSide(piece);
    if (!side) return false;
    if (target && xiangqiPieceSide(target) === side) return false;
    if (fr === tr && fc === tc) return false;
    const dr = tr - fr;
    const dc = tc - fc;
    const adr = Math.abs(dr);
    const adc = Math.abs(dc);
    const kind = piece <= 7 ? piece : piece - 7;
    if (kind === 1) {
      if (dr !== 0 && dc !== 0) return false;
      return countXiangqiBetween(board, fr, fc, tr, tc) === 0;
    }
    if (kind === 2) {
      if (!((adr === 2 && adc === 1) || (adr === 1 && adc === 2))) return false;
      if (adr === 2) return board[fr + dr / 2][fc] === 0;
      return board[fr][fc + dc / 2] === 0;
    }
    if (kind === 3) {
      if (adr !== 2 || adc !== 2) return false;
      if (board[fr + dr / 2][fc + dc / 2] !== 0) return false;
      if (side === 1 && tr < 5) return false;
      if (side === 2 && tr > 4) return false;
      return true;
    }
    if (kind === 4) {
      if (adr !== 1 || adc !== 1) return false;
      if (tc < 3 || tc > 5) return false;
      if (side === 1 && (tr < 7 || tr > 9)) return false;
      if (side === 2 && (tr < 0 || tr > 2)) return false;
      return true;
    }
    if (kind === 5) {
      const inPalace = tc >= 3 && tc <= 5 && ((side === 1 && tr >= 7 && tr <= 9) || (side === 2 && tr >= 0 && tr <= 2));
      if (!inPalace) return false;
      if (adr + adc === 1) return true;
      if (fc === tc && target && (target === 5 || target === 12)) {
        return countXiangqiBetween(board, fr, fc, tr, tc) === 0;
      }
      return false;
    }
    if (kind === 6) {
      if (dr !== 0 && dc !== 0) return false;
      const between = countXiangqiBetween(board, fr, fc, tr, tc);
      if (target === 0) return between === 0;
      return between === 1;
    }
    if (kind === 7) {
      if (side === 1) {
        if (dr === -1 && dc === 0) return true;
        if (fr <= 4 && dr === 0 && adc === 1) return true;
        return false;
      }
      if (dr === 1 && dc === 0) return true;
      if (fr >= 5 && dr === 0 && adc === 1) return true;
      return false;
    }
    return false;
  }

  function rebuildTrialBoard() {
    if (!snapshots.length) return;
    const base = snapshots[Math.max(0, Math.min(snapshots.length - 1, trialBaseStep))];
    const depth = Math.max(0, Math.min(trialBranch.length, trialDepth));
    if (gameType === 'gomoku') {
      let board = cloneBoard(base.board);
      let numbers = base.numbers ? cloneBoard(base.numbers) : createEmptyBoard(15, 15);
      let lastMove = base.lastMove ? { ...base.lastMove } : null;
      for (let i = 0; i < depth; i++) {
        const m = trialBranch[i];
        if (!m) continue;
        const row = Number(m.row);
        const col = Number(m.col);
        if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= 15 || col < 0 || col >= 15) continue;
        if (board[row][col] !== 0) continue;
        const color = m.color === 2 ? 2 : 1;
        board[row][col] = color;
        numbers[row][col] = m.num;
        lastMove = { row, col, color };
      }
      trialBoard = board;
      trialNumbers = numbers;
      trialLastMove = lastMove;
      trialNextColor = ((trialBaseStep + depth) % 2 === 0) ? 1 : 2;
      return;
    }
    if (gameType === 'xiangqi') {
      let board = cloneBoard(base.board);
      let lastMove = base.lastMove ? { ...base.lastMove } : null;
      for (let i = 0; i < depth; i++) {
        const m = trialBranch[i];
        if (!m) continue;
        const piece = board[m.fromRow] ? board[m.fromRow][m.fromCol] : 0;
        const captured = board[m.toRow] ? board[m.toRow][m.toCol] : 0;
        board[m.toRow][m.toCol] = piece;
        board[m.fromRow][m.fromCol] = 0;
        lastMove = { fromRow: m.fromRow, fromCol: m.fromCol, toRow: m.toRow, toCol: m.toCol, piece, captured };
      }
      trialBoard = board;
      trialNumbers = null;
      trialLastMove = lastMove;
      trialNextColor = ((trialBaseStep + depth) % 2 === 0) ? 1 : 2;
      return;
    }
    let board = cloneBoard(base.board);
    let numbers = base.numbers ? cloneBoard(base.numbers) : createEmptyBoard(19, 19);
    let lastMove = base.lastMove ? { ...base.lastMove } : null;
    for (let i = 0; i < depth; i++) {
      const m = trialBranch[i];
      const placed = placeGoStone(board, numbers, m.row, m.col, m.color, m.num);
      if (placed) {
        board = placed.board;
        numbers = placed.numbers;
        lastMove = { row: m.row, col: m.col, color: m.color, capturedCount: placed.captured };
      }
    }
    trialBoard = board;
    trialNumbers = numbers;
    trialLastMove = lastMove;
    trialNextColor = ((trialBaseStep + depth) % 2 === 0) ? 1 : 2;
  }

  function trialMoveLabel(m) {
    if (!m) return '';
    if (gameType === 'xiangqi') {
      return xqMoveText({ fromRow: m.fromRow, fromCol: m.fromCol, toRow: m.toRow, toCol: m.toCol, piece: m.piece, captured: m.captured }, m.color === 1);
    }
    if (gameType === 'gomoku') return gomokuCoordText(m.row, m.col);
    return goCoordText(m.row, m.col);
  }

  function buildTrialSnapshot() {
    const lastB = trialDepth > 0 ? trialBranch[trialDepth - 1] : null;
    let note = `试下模式 · 主线第 ${trialBaseStep} 手 · 支线第 ${trialDepth} 手`;
    if (lastB) {
      const label = trialMoveLabel(lastB);
      if (gameType === 'xiangqi') note += ` · ${lastB.color === 1 ? '红方' : '黑方'} ${label}`;
      else note += ` · ${lastB.color === 1 ? '黑棋' : '白棋'} ${label}`;
    }
    return {
      board: trialBoard,
      numbers: trialNumbers,
      lastMove: trialLastMove,
      moveCount: trialBaseStep + trialDepth,
      note
    };
  }

  function clearTrialFlags() {
    trialMode = false;
    trialBranch = [];
    trialDepth = 0;
    trialBoard = null;
    trialNumbers = null;
    trialLastMove = null;
    trialNextColor = 1;
    trialSelected = null;
  }

  function resetTrialState() {
    clearTrialFlags();
    trialBaseStep = 0;
  }

  function updateTrialControls() {
    const isSupported = TRIAL_GAMES.includes(gameType) && snapshots.length > 0;
    const btnMode = document.getElementById('btnTrialMode');
    const btnUndo = document.getElementById('btnTrialUndo');
    const btnMain = document.getElementById('btnTrialMain');
    [btnMode, btnUndo, btnMain].forEach((b) => { if (b) b.classList.toggle('hidden', !isSupported); });
    if (btnMode) {
      btnMode.classList.toggle('active', trialMode);
      btnMode.setAttribute('aria-pressed', trialMode ? 'true' : 'false');
    }
    if (btnUndo) btnUndo.disabled = !trialMode || trialDepth <= 0;
    if (btnMain) btnMain.disabled = !trialMode;
  }

  function renderTrialTree() {
    const el = document.getElementById('replayTrialTree');
    if (!el) return;
    if (!trialMode || !TRIAL_GAMES.includes(gameType)) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    el.classList.remove('hidden');
    el.textContent = '';
    const line = document.createElement('div');
    line.className = 'replay-trial-line';
    const root = document.createElement('button');
    root.type = 'button';
    root.className = `replay-btn replay-trial-node${trialDepth === 0 ? ' active' : ''}`;
    root.textContent = `主线 第${trialBaseStep}手`;
    root.addEventListener('click', () => setTrialDepth(0));
    line.appendChild(root);
    const arrow = document.createElement('span');
    arrow.className = 'replay-trial-arrow';
    arrow.textContent = '→';
    line.appendChild(arrow);
    const tag = document.createElement('span');
    tag.className = 'replay-trial-tag';
    tag.textContent = '支线:';
    line.appendChild(tag);
    if (!trialBranch.length) {
      const empty = document.createElement('span');
      empty.className = 'replay-trial-empty';
      empty.textContent = gameType === 'xiangqi' ? '点击选中本方棋子，再点目标格走子' : '点击棋盘空交叉点落子';
      line.appendChild(empty);
    }
    trialBranch.forEach((m, i) => {
      const depth = i + 1;
      const node = document.createElement('button');
      node.type = 'button';
      node.className = `replay-btn replay-trial-node${depth === trialDepth ? ' active' : ''}`;
      node.textContent = trialMoveLabel(m);
      node.title = gameType === 'xiangqi'
        ? `第 ${trialBaseStep + depth} 步 ${m.color === 1 ? '红方' : '黑方'}`
        : `第 ${m.num} 手 ${m.color === 1 ? '黑棋' : '白棋'}`;
      node.addEventListener('click', () => setTrialDepth(depth));
      line.appendChild(node);
      if (i < trialBranch.length - 1) {
        const a = document.createElement('span');
        a.className = 'replay-trial-arrow';
        a.textContent = '→';
        line.appendChild(a);
      }
    });
    el.appendChild(line);
  }

  function setTrialDepth(depth) {
    if (!trialMode) return;
    trialDepth = Math.max(0, Math.min(trialBranch.length, depth));
    trialSelected = null;
    rebuildTrialBoard();
    renderCurrentStep(false);
  }

  function enterTrialMode() {
    if (!TRIAL_GAMES.includes(gameType) || !snapshots.length) return;
    stopAutoPlay();
    trialMode = true;
    trialBaseStep = Math.max(0, Math.min(snapshots.length - 1, currentStep));
    trialBranch = [];
    trialDepth = 0;
    trialSelected = null;
    rebuildTrialBoard();
    updateTrialControls();
    renderTrialTree();
    renderCurrentStep(false);
  }

  function exitTrialMode(restoreMain) {
    if (!trialMode) return;
    clearTrialFlags();
    if (restoreMain) currentStep = Math.max(0, Math.min(snapshots.length - 1, trialBaseStep));
    updateTrialControls();
    renderTrialTree();
    renderCurrentStep(false);
  }

  function handleTrialBoardClick(e) {
    if (!trialMode || !TRIAL_GAMES.includes(gameType) || !trialBoard || !canvas) return;
    const cell = eventToReplayCell(e);
    if (!cell) return;
    const { row, col } = cell;
    if (gameType === 'go') {
      if (row < 0 || row >= 19 || col < 0 || col >= 19) return;
      if (trialDepth < trialBranch.length) trialBranch = trialBranch.slice(0, trialDepth);
      const color = trialNextColor;
      const num = trialBaseStep + trialDepth + 1;
      const placed = placeGoStone(trialBoard, trialNumbers, row, col, color, num);
      if (!placed) return;
      trialBranch.push({ row, col, color, num });
      trialDepth = trialBranch.length;
      trialBoard = placed.board;
      trialNumbers = placed.numbers;
      trialLastMove = { row, col, color, capturedCount: placed.captured };
      trialNextColor = ((trialBaseStep + trialDepth) % 2 === 0) ? 1 : 2;
      renderCurrentStep(false);
      return;
    }
    if (gameType === 'gomoku') {
      if (row < 0 || row >= 15 || col < 0 || col >= 15) return;
      if (!trialBoard[row] || trialBoard[row][col] !== 0) return;
      if (trialDepth < trialBranch.length) trialBranch = trialBranch.slice(0, trialDepth);
      const color = trialNextColor === 2 ? 2 : 1;
      const num = trialBaseStep + trialDepth + 1;
      if (!trialNumbers) trialNumbers = createEmptyBoard(15, 15);
      trialBoard[row][col] = color;
      trialNumbers[row][col] = num;
      trialBranch.push({ row, col, color, num });
      trialDepth = trialBranch.length;
      trialLastMove = { row, col, color };
      trialNextColor = ((trialBaseStep + trialDepth) % 2 === 0) ? 1 : 2;
      renderCurrentStep(false);
      return;
    }
    if (gameType === 'xiangqi') {
      if (row < 0 || row >= 10 || col < 0 || col >= 9 || !trialBoard[row]) return;
      const piece = trialBoard[row][col];
      const side = trialNextColor === 2 ? 2 : 1;
      const pieceSide = xiangqiPieceSide(piece);
      if (!trialSelected) {
        if (pieceSide === side) {
          trialSelected = { row, col };
          renderCurrentStep(false, true);
        }
        return;
      }
      if (trialSelected.row === row && trialSelected.col === col) {
        trialSelected = null;
        renderCurrentStep(false, true);
        return;
      }
      if (pieceSide === side) {
        trialSelected = { row, col };
        renderCurrentStep(false, true);
        return;
      }
      if (!isValidXiangqiTrialMove(trialBoard, trialSelected.row, trialSelected.col, row, col)) return;
      if (trialDepth < trialBranch.length) trialBranch = trialBranch.slice(0, trialDepth);
      const fromRow = trialSelected.row;
      const fromCol = trialSelected.col;
      const movingPiece = trialBoard[fromRow][fromCol];
      const captured = trialBoard[row][col];
      trialBoard[row][col] = movingPiece;
      trialBoard[fromRow][fromCol] = 0;
      trialBranch.push({ fromRow, fromCol, toRow: row, toCol: col, piece: movingPiece, captured, color: side });
      trialDepth = trialBranch.length;
      trialLastMove = { fromRow, fromCol, toRow: row, toCol: col, piece: movingPiece, captured };
      trialSelected = null;
      trialNextColor = ((trialBaseStep + trialDepth) % 2 === 0) ? 1 : 2;
      renderCurrentStep(false);
    }
  }

  function renderCurrentStep(playSound, skipAnalysisSchedule) {
    if (!snapshots.length || !ctx) return;
    const idx = Math.max(0, Math.min(snapshots.length - 1, currentStep));
    currentStep = idx;
    const snap = (trialMode && TRIAL_GAMES.includes(gameType)) ? buildTrialSnapshot() : snapshots[idx];

    if (gameType === 'gomoku') renderGomokuOrGo(snap, 15);
    else if (gameType === 'go') renderGomokuOrGo(snap, 19);
    else if (gameType === 'xiangqi') renderXiangqi(snap);

    renderEvalChart();
    renderTrialTree();
    updateTrialControls();

    const banner = document.getElementById('replayStepBanner');
    if (banner) banner.textContent = (window.ReplayHuolong && ReplayHuolong.noteWithHint) ? ReplayHuolong.noteWithHint(gameType, snapshots, idx, getEvalPoints()) : (snap.note || '');

    const slider = document.getElementById('stepSlider');
    const counter = document.getElementById('stepCounter');
    const total = Math.max(0, snapshots.length - 1);
    if (slider) {
      slider.max = String(total);
      slider.value = String(currentStep);
    }
    if (counter) counter.textContent = `${currentStep} / ${total}`;

    const btnFirst = document.getElementById('btnFirst');
    const btnPrev = document.getElementById('btnPrev');
    const btnNext = document.getElementById('btnNext');
    const btnLast = document.getElementById('btnLast');
    if (btnFirst) btnFirst.disabled = currentStep <= 0;
    if (btnPrev) btnPrev.disabled = currentStep <= 0;
    if (btnNext) btnNext.disabled = currentStep >= total;
    if (btnLast) btnLast.disabled = currentStep >= total;

    if (playSound && currentStep > 0 && typeof SoundFX !== 'undefined' && SoundFX && typeof SoundFX.playMove === 'function') {
      SoundFX.playMove();
    }
    updateReplayAiButton();
    if (!skipAnalysisSchedule) scheduleReplayAnalysis(200);
  }

  function stopAutoPlay() {
    if (playingTimer) {
      clearInterval(playingTimer);
      playingTimer = null;
    }
    const btnPlay = document.getElementById('btnPlay');
    if (btnPlay) btnPlay.textContent = '▶ 播放';
  }

  function toggleAutoPlay() {
    if (playingTimer) {
      stopAutoPlay();
      return;
    }
    const total = Math.max(0, snapshots.length - 1);
    if (total === 0) return;
    if (currentStep >= total) {
      currentStep = 0;
      renderCurrentStep(false);
    }
    const btnPlay = document.getElementById('btnPlay');
    if (btnPlay) btnPlay.textContent = '⏸ 暂停';
    playingTimer = setInterval(() => {
      if (currentStep >= total) {
        stopAutoPlay();
        return;
      }
      currentStep += 1;
      renderCurrentStep(true);
    }, playSpeedMs);
  }

  function goToStep(step, playSound) {
    stopAutoPlay();
    if (trialMode) clearTrialFlags();
    currentStep = Math.max(0, Math.min(snapshots.length - 1, step));
    renderCurrentStep(playSound);
  }

  function renderMatchHeader(match) {
    const titleEl = document.getElementById('replayTitle');
    const metaEl = document.getElementById('replayMeta');
    const gameLabel = GAME_LABELS[match.game] || match.game || '棋类';
    if (titleEl) {
      titleEl.textContent = `📼 ${gameLabel}棋谱复盘 · 房间 #${match.roomId ?? '-'}`;
    }

    const playersHtml = (Array.isArray(match.players) ? match.players : []).map(p => {
      if (typeof p === 'string') return esc(p);
      if (!p || !p.name) return '';
      const bot = p.isBot ? '🤖' : '';
      const posLabel = p.position === 'black' ? '黑'
        : p.position === 'white' ? '白'
          : p.position === 'red' ? '红' : '';
      return `${posLabel ? `[${posLabel}] ` : ''}${bot}${esc(p.name)}`;
    }).filter(Boolean).join(' vs ');

    const winnerText = match.winner === 'draw' ? '和棋'
      : match.winner ? `${match.winner} 胜` : '已结束';

    if (metaEl) {
      metaEl.innerHTML = `
        <span><b>对阵：</b>${playersHtml || '-'}</span>
        <span><b>结果：</b><span class="replay-winner-text">${esc(winnerText)}</span></span>
        <span><b>总手数：</b>${moves.length} 手</span>
        <span class="meta-dim">结束时间：${esc(formatDateTime(match.endedAt))}</span>`;
    }
  }

  // ===================== 导出棋谱（纯前端 Blob 下载） =====================
  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function formatDateOnly(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function playerNameBySide(match, position) {
    const list = Array.isArray(match && match.players) ? match.players : [];
    const found = list.find((p) => p && typeof p === 'object' && p.position === position);
    if (found && found.name) return String(found.name);
    const fallback = list[position === 'black' || position === 'red' ? 0 : 1];
    if (typeof fallback === 'string') return fallback;
    if (fallback && fallback.name) return String(fallback.name);
    return position === 'red' ? '红方' : (position === 'black' ? '黑方' : '白方');
  }

  function replayResultText(match) {
    if (!match || match.winner == null) return '已结束';
    if (match.winner === 'draw' || match.winner === 'draw_agreed') return '和棋';
    return `${match.winner} 胜`;
  }

  function sgfEscape(value) {
    return String(value == null ? '' : value)
      .replace(/[\r\n]+/g, ' ')
      .replace(/\\/g, '\\\\')
      .replace(/]/g, '\\]');
  }

  function sgfCoord(row, col) {
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 18 || col < 0 || col > 18) return null;
    return String.fromCharCode(97 + col) + String.fromCharCode(97 + row);
  }

  function buildSgfText(match, rawMoves) {
    const black = playerNameBySide(match, 'black');
    const white = playerNameBySide(match, 'white');
    let re = '?';
    if (match && match.winner === 'draw') re = '0';
    else if (match && match.winner && String(match.winner) === black) re = 'B+';
    else if (match && match.winner && String(match.winner) === white) re = 'W+';
    let body = '';
    let idx = 0;
    for (const raw of Array.isArray(rawMoves) ? rawMoves : []) {
      if (!raw || typeof raw !== 'object') continue;
      const rawColor = raw.color ?? (Array.isArray(raw) ? raw[2] : undefined);
      const isBlack = rawColor === 1 || rawColor === 'black' || (rawColor == null && idx % 2 === 0);
      const tag = isBlack ? 'B' : 'W';
      const row = Number(raw.row ?? raw.r ?? (Array.isArray(raw) ? raw[0] : -1));
      const col = Number(raw.col ?? raw.c ?? (Array.isArray(raw) ? raw[1] : -1));
      const isPass = !!raw.pass || row < 0 || col < 0;
      let coord = '';
      if (!isPass) {
        coord = sgfCoord(row, col);
        if (coord === null) {
          idx += 1;
          continue;
        }
      }
      body += `;${tag}[${coord}]`;
      idx += 1;
    }
    const date = match && match.endedAt ? `DT[${sgfEscape(formatDateOnly(match.endedAt).slice(0, 10))}]` : '';
    return `(;GM[1]FF[4]SZ[19]PB[${sgfEscape(black)}]PW[${sgfEscape(white)}]RE[${sgfEscape(re)}]${date}${body})`;
  }

  function gomokuCoordText(row, col) {
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 14 || col < 0 || col > 14) return '';
    return `${GOMOKU_COLS[col]}${15 - row}`;
  }

  function buildGomokuText(match, rawMoves) {
    const black = playerNameBySide(match, 'black');
    const white = playerNameBySide(match, 'white');
    const lines = [
      `五子棋棋谱 · 房间 #${match && match.roomId != null ? match.roomId : '-'}`,
      `黑方：${black}`,
      `白方：${white}`,
      `日期：${formatDateOnly(match && match.endedAt)}`,
      `结果：${replayResultText(match)}`,
      `总手数：${Array.isArray(rawMoves) ? rawMoves.length : 0}`,
      ''
    ];
    const rows = [];
    let idx = 0;
    for (const raw of Array.isArray(rawMoves) ? rawMoves : []) {
      if (!raw || typeof raw !== 'object') continue;
      const row = Number(raw.row ?? raw.r ?? (Array.isArray(raw) ? raw[0] : -1));
      const col = Number(raw.col ?? raw.c ?? (Array.isArray(raw) ? raw[1] : -1));
      const isBlack = raw.color === 1 || raw.color === 'black' || (raw.color == null && idx % 2 === 0);
      const side = isBlack ? '黑' : '白';
      const coord = gomokuCoordText(row, col) || `(${row + 1},${col + 1})`;
      rows.push(`${idx + 1}. ${side} ${coord}`);
      idx += 1;
    }
    for (let i = 0; i < rows.length; i += 2) {
      lines.push(rows.slice(i, i + 2).join('  '));
    }
    return `${lines.join('\n')}\n`;
  }

  function xqMoveText(move, isRed) {
    const { fromRow, fromCol, toRow, toCol, piece, captured } = move;
    const side = isRed ? '红' : '黑';
    const pieceName = XIANGQI_CHARS[Number(piece)] || '';
    const cn = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
    const fromLine = isRed ? 9 - fromCol : fromCol + 1;
    const toLine = isRed ? 9 - toCol : toCol + 1;
    const step = Math.abs(toRow - fromRow);
    const dirCh = toRow === fromRow ? '平' : (isRed ? (toRow < fromRow ? '进' : '退') : (toRow > fromRow ? '进' : '退'));
    const lineName = (n) => (isRed ? cn[n - 1] : String(n));
    const straight = ['车', '俥', '車', '砲', '炮', '兵', '卒', '帅', '帥', '将', '將'].includes(pieceName);
    const tail = dirCh === '平' ? lineName(toLine) : (straight ? lineName(step) : lineName(toLine));
    if (!pieceName || !fromLine || !tail) {
      return `${side} (${fromRow},${fromCol})→(${toRow},${toCol})`;
    }
    const cap = captured ? `（吃${XIANGQI_CHARS[Number(captured)] || '子'}）` : '';
    return `${side}${pieceName}${lineName(fromLine)}${dirCh}${tail}${cap}`;
  }

  function buildXiangqiText(match, rawMoves) {
    const red = playerNameBySide(match, 'red');
    const black = playerNameBySide(match, 'black');
    const lines = [
      `中国象棋棋谱 · 房间 #${match && match.roomId != null ? match.roomId : '-'}`,
      `红方：${red}  vs  黑方：${black}`,
      `日期：${formatDateOnly(match && match.endedAt)}`,
      `结果：${replayResultText(match)}`,
      `总步数：${Array.isArray(rawMoves) ? rawMoves.length : 0}`,
      ''
    ];
    const board = createXiangqiInitialBoard();
    let idx = 0;
    let turn = 1;
    let line = '';
    for (const raw of Array.isArray(rawMoves) ? rawMoves : []) {
      if (!raw || typeof raw !== 'object') continue;
      const fromRow = Number(raw.fromRow ?? (raw.from && raw.from.row) ?? (Array.isArray(raw) ? raw[0] : NaN));
      const fromCol = Number(raw.fromCol ?? (raw.from && raw.from.col) ?? (Array.isArray(raw) ? raw[1] : NaN));
      const toRow = Number(raw.toRow ?? (raw.to && raw.to.row) ?? (Array.isArray(raw) ? raw[2] : NaN));
      const toCol = Number(raw.toCol ?? (raw.to && raw.to.col) ?? (Array.isArray(raw) ? raw[3] : NaN));
      if (![fromRow, fromCol, toRow, toCol].every(Number.isFinite)) continue;
      if (fromRow < 0 || fromRow > 9 || fromCol < 0 || fromCol > 8 || toRow < 0 || toRow > 9 || toCol < 0 || toCol > 8) continue;
      const piece = board[fromRow][fromCol];
      const captured = board[toRow][toCol];
      board[toRow][toCol] = piece;
      board[fromRow][fromCol] = 0;
      const rawColor = raw.color ?? (Array.isArray(raw) ? raw[4] : undefined);
      const isRed = rawColor === 1 || rawColor === 'red' || (rawColor == null && (piece ? piece <= 7 : idx % 2 === 0));
      const txt = xqMoveText({ fromRow, fromCol, toRow, toCol, piece, captured }, isRed);
      if (!txt) continue;
      idx += 1;
      if (idx % 2 === 1) {
        line = `${turn}. ${txt}`;
      } else {
        line += `   ${txt}`;
        lines.push(line);
        line = '';
        turn += 1;
      }
    }
    if (line) lines.push(line);
    return `${lines.join('\n')}\n`;
  }

  function sanitizeId(raw) {
    return String(raw == null ? '' : raw).replace(/[^a-zA-Z0-9_-]/g, '_') || 'unknown';
  }

  function downloadText(filename, text, mime) {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportReplayRecord() {
    if (!matchData || !BOARD_GAMES.includes(gameType)) {
      if (typeof showNotification === 'function') showNotification('当前对局暂不支持导出棋谱', 'info');
      return;
    }
    const queryId = new URLSearchParams(location.search).get('id');
    const id = sanitizeId(queryId || matchData.id || matchData.roomId);
    if (gameType === 'go') {
      downloadText(`go-replay-${id}.sgf`, buildSgfText(matchData, moves), 'application/x-go-sgf;charset=utf-8');
    } else if (gameType === 'gomoku') {
      downloadText(`gomoku-replay-${id}.txt`, buildGomokuText(matchData, moves), 'text/plain;charset=utf-8');
    } else {
      downloadText(`xiangqi-replay-${id}.txt`, buildXiangqiText(matchData, moves), 'text/plain;charset=utf-8');
    }
    if (typeof showNotification === 'function') showNotification('棋谱已导出', 'success', 2200);
  }

  function setReplayBoardToolsVisible(visible) {
    const host = document.getElementById('replayBoardStyleHost');
    const exportBtn = document.getElementById('exportRecordBtn');
    const printBtn = document.getElementById('printRecordBtn');
    if (host) host.classList.toggle('hidden', !visible);
    if (exportBtn) exportBtn.classList.toggle('hidden', !visible);
    if (printBtn) printBtn.classList.toggle('hidden', !visible);
  }

  function mountReplayBoardTools() {
    const supported = BOARD_GAMES.includes(gameType);
    setReplayBoardToolsVisible(supported);
    const host = document.getElementById('replayBoardStyleHost');
    if (supported && host && typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.mountSettingsControl === 'function') {
      BoardVisuals.mountSettingsControl(host, {
        game: gameType,
        onChange: () => {
          updateNumberToggleBtn();
          renderCurrentStep(false);
        }
      });
    }
  }

  function showError(msg) {
    const emptyEl = document.getElementById('replayEmpty');
    const boardEl = document.getElementById('replayBoard');
    const ctrlEl = document.getElementById('replayControls');
    if (boardEl) boardEl.classList.add('hidden');
    if (ctrlEl) ctrlEl.classList.add('hidden');
    setReplayBoardToolsVisible(false);
    ['btnTrialMode', 'btnTrialUndo', 'btnTrialMain'].forEach((id) => {
      const b = document.getElementById(id);
      if (b) b.classList.add('hidden');
    });
    const treeEl = document.getElementById('replayTrialTree');
    if (treeEl) treeEl.classList.add('hidden');
    const evalWrap = document.getElementById('replayEvalWrap');
    if (evalWrap) evalWrap.classList.add('hidden');
    const btnAi = document.getElementById('btnAiAnalysis');
    if (btnAi) btnAi.classList.add('hidden');
    updateBlunderButtons([]);
    if (emptyEl) {
      emptyEl.classList.remove('hidden');
      emptyEl.textContent = msg;
    }
  }

  async function loadReplay() {
    const params = new URLSearchParams(location.search);
    const id = params.get('id');
    if (!id) {
      showError('缺少对局编号（id），无法加载棋谱。');
      return;
    }

    try {
      const fetchFn = typeof authFetch === 'function' ? authFetch : fetch;
      const res = await fetchFn(`/api/records/${encodeURIComponent(id)}/replay`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data || !data.ok || !data.match) {
        showError((data && data.message) || '棋谱不存在或暂无权限查看');
        return;
      }

      matchData = data.match;
      gameType = String(matchData.game || '').toLowerCase();
      const rawReplay = matchData.replay;
      if (Array.isArray(rawReplay)) {
        moves = rawReplay;
      } else if (rawReplay && Array.isArray(rawReplay.moves)) {
        moves = rawReplay.moves;
      } else {
        moves = [];
      }
      evalHistory = extractEvalHistory(matchData);
      evalPointsCache = null;
      resetTrialState();

      renderMatchHeader(matchData);

      if (gameType === 'huolong' && window.ReplayHuolong && window.ReplayHuolong.mount(matchData, id)) return;
      if (!BOARD_GAMES.includes(gameType)) {
        showError('当前仅支持五子棋、围棋、中国象棋、攉龙复盘。');
        return;
      }
      if (!moves.length) {
        showError('该对局暂无步法棋谱记录。');
        return;
      }

      buildSnapshots();

      const emptyEl = document.getElementById('replayEmpty');
      const ctrlEl = document.getElementById('replayControls');
      if (emptyEl) emptyEl.classList.add('hidden');
      if (canvas) canvas.classList.remove('hidden');
      if (ctrlEl) ctrlEl.classList.remove('hidden');

      const btnNum = document.getElementById('btnToggleNumbers');
      const btnFlip = document.getElementById('btnFlipBoard');
      if (btnNum) btnNum.classList.toggle('hidden', gameType === 'xiangqi');
      if (btnFlip) btnFlip.classList.toggle('hidden', gameType !== 'xiangqi');

      mountReplayBoardTools();
      updateNumberToggleBtn();
      currentStep = snapshots.length - 1; // 默认先展示终局全貌，便于直接复盘或一键回到首手播放
      renderCurrentStep(false);
    } catch (_) {
      showError('网络错误，加载棋谱失败，请稍后重试。');
    }
  }

  const ReplayEvalUtils = {
    BAD_MOVE_THRESHOLD,
    badMoveThreshold,
    isBadMove,
    normalizeEvalHistory,
    buildEvalPoints,
    findBadMoves,
    stepFromChartClick
  };

  const ReplayExportUtils = {
    buildSgfText,
    buildGomokuText,
    buildXiangqiText,
    sgfCoord,
    sgfEscape
  };

  if (typeof window !== 'undefined') {
    window.ReplayEvalUtils = ReplayEvalUtils;
    window.ReplayExportUtils = ReplayExportUtils;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ReplayEvalUtils;
    module.exports.ReplayEvalUtils = ReplayEvalUtils;
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  window.addEventListener('DOMContentLoaded', () => {
    applyUserTheme();
    canvas = document.getElementById('replayBoard');
    ctx = canvas ? canvas.getContext('2d') : null;
    if (canvas) {
      canvas.addEventListener('click', handleTrialBoardClick);
      canvas.addEventListener('mousemove', onReplayBoardMouseMove);
      canvas.addEventListener('mouseleave', onReplayBoardMouseLeave);
    }
    updateNumberToggleBtn();

    if (typeof SoundFX !== 'undefined' && SoundFX && typeof SoundFX.bindToggleButton === 'function') {
      SoundFX.bindToggleButton('soundToggleBtn');
    }

    document.getElementById('replayBackBtn').addEventListener('click', () => {
      if (history.length > 1) history.back();
      else location.href = '/login.html';
    });

    const exportBtn = document.getElementById('exportRecordBtn');
    if (exportBtn) exportBtn.addEventListener('click', exportReplayRecord);
    const printBtn = document.getElementById('printRecordBtn');
    if (printBtn) printBtn.onclick = () => window.ReplayHuolong && ReplayHuolong.printBoard && ReplayHuolong.printBoard(gameType, matchData, snapshots, canvas, formatDateOnly, replayResultText);

    document.getElementById('btnFirst').addEventListener('click', () => goToStep(0, false));
    document.getElementById('btnPrev').addEventListener('click', () => goToStep(currentStep - 1, true));
    document.getElementById('btnPlay').addEventListener('click', toggleAutoPlay);
    document.getElementById('btnNext').addEventListener('click', () => goToStep(currentStep + 1, true));
    document.getElementById('btnLast').addEventListener('click', () => goToStep(snapshots.length - 1, false));

    document.getElementById('stepSlider').addEventListener('input', (e) => {
      const val = parseInt(e.target.value, 10);
      if (Number.isFinite(val)) goToStep(val, false);
    });

    const btnSpeed = document.getElementById('btnSpeed');
    btnSpeed.addEventListener('click', () => {
      playSpeedMs = playSpeedMs === 800 ? 1500 : 800;
      btnSpeed.textContent = playSpeedMs === 800 ? '⚡ 0.8s' : '🐢 1.5s';
      if (playingTimer) {
        stopAutoPlay();
        toggleAutoPlay();
      }
    });

    const btnNum = document.getElementById('btnToggleNumbers');
    btnNum.addEventListener('click', () => {
      const cur = currentMoveNumberMode(gameType || 'go');
      const next = MOVE_MODE_ORDER[(MOVE_MODE_ORDER.indexOf(cur) + 1) % MOVE_MODE_ORDER.length];
      setMoveNumberMode(next);
    });

    const btnAiAnalysis = document.getElementById('btnAiAnalysis');
    if (btnAiAnalysis) {
      btnAiAnalysis.addEventListener('click', () => {
        if (aiAnalysisEnabled) disableReplayAiAnalysis();
        else enableReplayAiAnalysis();
      });
    }

    const btnPrevBlunder = document.getElementById('btnPrevBlunder');
    const btnNextBlunder = document.getElementById('btnNextBlunder');
    if (btnPrevBlunder) btnPrevBlunder.addEventListener('click', () => jumpBlunder(-1));
    if (btnNextBlunder) btnNextBlunder.addEventListener('click', () => jumpBlunder(1));

    const btnTrialMode = document.getElementById('btnTrialMode');
    const btnTrialUndo = document.getElementById('btnTrialUndo');
    const btnTrialMain = document.getElementById('btnTrialMain');
    if (btnTrialMode) {
      btnTrialMode.addEventListener('click', () => {
        if (trialMode) exitTrialMode(true);
        else enterTrialMode();
      });
    }
    if (btnTrialUndo) {
      btnTrialUndo.addEventListener('click', () => {
        if (!trialMode || trialDepth <= 0) return;
        setTrialDepth(trialDepth - 1);
      });
    }
    if (btnTrialMain) {
      btnTrialMain.addEventListener('click', () => {
        if (trialMode) exitTrialMode(true);
      });
    }

    const evalChart = document.getElementById('replayEvalChart');
    if (evalChart) {
      evalChart.addEventListener('click', (e) => {
        if (!CHART_GAMES.includes(gameType) || !snapshots.length) return;
        const total = Math.max(0, snapshots.length - 1);
        if (total <= 0) return;
        const rect = evalChart.getBoundingClientRect();
        if (!rect.width) return;
        const step = stepFromChartClick(e.clientX, rect.left, rect.width, total);
        goToStep(step, true);
      });
    }

    const btnFlip = document.getElementById('btnFlipBoard');
    btnFlip.addEventListener('click', () => {
      flippedXiangqi = !flippedXiangqi;
      btnFlip.classList.toggle('active', flippedXiangqi);
      renderCurrentStep(false);
    });

    document.addEventListener('keydown', (e) => {
      if (!snapshots.length) return;
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goToStep(currentStep - 1, true);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goToStep(currentStep + 1, true);
      } else if (e.key === ' ') {
        e.preventDefault();
        toggleAutoPlay();
      } else if (e.key === 'Home') {
        e.preventDefault();
        goToStep(0, false);
      } else if (e.key === 'End') {
        e.preventDefault();
        goToStep(snapshots.length - 1, false);
      }
    });

    loadReplay();
  });
})();
